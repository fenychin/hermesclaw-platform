// @vitest-environment node
/**
 * heartbeat / DELETE 单测（Phase 5）
 *
 * 覆盖：
 * 1. heartbeat 成功 → lastHeartbeatAt 更新
 * 2. heartbeat 距过期 < 60s → 自动续期
 * 3. heartbeat session 不存在 → 404
 * 4. heartbeat session 已 stopped → 410
 * 5. DELETE session 成功 → 关闭并清理
 * 6. DELETE 跨 workspace 拒绝
 * 7. DELETE 已 stopped 状态 → 409
 */

import { describe, it, expect, vi, beforeEach } from "vitest"
import { POST as heartbeatPOST } from "../heartbeat/route"
import { DELETE as sessionDELETE } from "../route"

vi.mock("@/lib/auth", () => ({
  auth: vi.fn(() => Promise.resolve({ user: { email: "member@hermesclaw.ai" } })),
}))

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock("@/lib/workspace", () => ({
  buildWorkspaceContext: vi.fn(() =>
    Promise.resolve({ workspaceId: "ws-test-123", role: "MEMBER", userId: "u-test-123" })
  ),
  hasMinRole: vi.fn(() => true),
}))

const mockSessionFindFirst = vi.fn()
const mockSessionUpdate = vi.fn()
const mockProfileFindUnique = vi.fn()
const mockProfileUpdate = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    liveBrowserSession: {
      findFirst: (...args: unknown[]) => mockSessionFindFirst(...args),
      update: (...args: unknown[]) => mockSessionUpdate(...args),
    },
    // 2026-09-10：DELETE 路由新增 profile 反查（保证 cookie 加解密 key 与解密侧一致）
    browserProfile: {
      findUnique: (...args: unknown[]) => mockProfileFindUnique(...args),
      update: (...args: unknown[]) => mockProfileUpdate(...args),
    },
  },
}))

// 2026-09-10：DELETE 路由新增 screencast WS registry 注销（修复只增不减的句柄泄漏）
vi.mock("@/lib/server/browser-screencast-server", () => ({
  unregisterScreencastSession: vi.fn(),
}))

// Phase 5：完整 mock audit 模块（writeAuditLog / actorFromSession / createAuditEntry / updateAuditEntry）
vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue({}),
  actorFromSession: vi.fn().mockResolvedValue("u-test-123"),
  createAuditEntry: vi.fn().mockResolvedValue({ auditId: "audit-stub" }),
  updateAuditEntry: vi.fn().mockResolvedValue({}),
}))

/** 构造 heartbeat 请求（POST） */
function makeHeartbeatRequest(sessionId: string, body: unknown = {}): Request {
  return new Request(`http://test/api/browser/sessions/${sessionId}/heartbeat`, {
    method: "POST",
    body: JSON.stringify(body),
  })
}

/** 构造 DELETE 请求 */
function makeDeleteRequest(sessionId: string): Request {
  return new Request(`http://test/api/browser/sessions/${sessionId}`, {
    method: "DELETE",
  })
}

/** 调 heartbeatPOST（withRBAC 包装 = (request, routeContext) → Response） */
function callHeartbeat(sessionId: string, body: unknown = {}) {
  return heartbeatPOST(
    makeHeartbeatRequest(sessionId, body),
    { params: Promise.resolve({ sessionId }) },
  )
}

/** 调 sessionDELETE */
function callDelete(sessionId: string) {
  return sessionDELETE(
    makeDeleteRequest(sessionId),
    { params: Promise.resolve({ sessionId }) },
  )
}

beforeEach(() => {
  mockSessionFindFirst.mockReset()
  mockSessionUpdate.mockReset()
  mockProfileFindUnique.mockReset().mockResolvedValue({
    profileId: "bp-test-1",
    ownerUserId: "u-test-123",
    workspaceId: "ws-test-123",
  })
  mockProfileUpdate.mockReset().mockResolvedValue({})
  // 清空进程内 session registry，避免用例间串扰
  globalThis.__browserSessionRegistry = undefined
})

describe("POST /api/browser/sessions/[sessionId]/heartbeat", () => {
  it("成功路径：lastHeartbeatAt 更新且不续期（距过期 > 60s）", async () => {
    const futureExpiry = new Date(Date.now() + 30 * 60 * 1000)
    mockSessionFindFirst.mockResolvedValue({
      id: "db-1",
      sessionId: "sess-1",
      workspaceId: "ws-test-123",
      userId: "u-test-123",
      profileId: "prof-1",
      status: "running",
      workflowRunId: null,
      expiresAt: futureExpiry,
    })
    mockSessionUpdate.mockResolvedValue({
      sessionId: "sess-1",
      status: "running",
      lastHeartbeatAt: new Date(),
      expiresAt: futureExpiry,
    })

    const response = await callHeartbeat("sess-1")
    const json = (await response.json()) as {
      success?: boolean
      data?: { sessionId: string; renewed: boolean }
    }

    expect(response.status).toBe(200)
    expect(json.success).toBe(true)
    expect(json.data?.sessionId).toBe("sess-1")
    expect(json.data?.renewed).toBe(false)
  })

  it("距过期 < 60s 自动续期到 now + extendTtlMs", async () => {
    const nearExpiry = new Date(Date.now() + 30_000) // 30s 后过期
    mockSessionFindFirst.mockResolvedValue({
      id: "db-1",
      sessionId: "sess-1",
      workspaceId: "ws-test-123",
      userId: "u-test-123",
      profileId: "prof-1",
      status: "running",
      workflowRunId: null,
      expiresAt: nearExpiry,
    })
    mockSessionUpdate.mockImplementation(({ data }: { data: { expiresAt: Date } }) => {
      return Promise.resolve({
        sessionId: "sess-1",
        status: "running",
        lastHeartbeatAt: new Date(),
        expiresAt: data.expiresAt,
      })
    })

    const response = await callHeartbeat("sess-1", { extendTtlMs: 60 * 60 * 1000 })
    const json = (await response.json()) as {
      success?: boolean
      data?: { renewed: boolean; expiresAt: string }
    }

    expect(response.status).toBe(200)
    expect(json.data?.renewed).toBe(true)
    // 续期后 expiresAt 应该是约 60min 后
    const newExpiry = new Date(json.data?.expiresAt ?? 0).getTime()
    const expectedExpiry = Date.now() + 60 * 60 * 1000
    expect(Math.abs(newExpiry - expectedExpiry)).toBeLessThan(5_000)
  })

  it("session 不存在 → 404", async () => {
    mockSessionFindFirst.mockResolvedValue(null)
    const response = await callHeartbeat("missing")
    expect(response.status).toBe(404)
  })

  it("session 已 stopped → 410 Gone", async () => {
    mockSessionFindFirst.mockResolvedValue({
      id: "db-1",
      sessionId: "sess-1",
      workspaceId: "ws-test-123",
      userId: "u-test-123",
      profileId: "prof-1",
      status: "stopped",
      workflowRunId: null,
      expiresAt: new Date(),
    })
    const response = await callHeartbeat("sess-1")
    expect(response.status).toBe(410)
  })

  it("session 已 failed → 410 Gone", async () => {
    mockSessionFindFirst.mockResolvedValue({
      id: "db-1",
      sessionId: "sess-1",
      workspaceId: "ws-test-123",
      userId: "u-test-123",
      profileId: "prof-1",
      status: "failed",
      workflowRunId: null,
      expiresAt: new Date(),
    })
    const response = await callHeartbeat("sess-1")
    expect(response.status).toBe(410)
  })
})

describe("DELETE /api/browser/sessions/[sessionId]", () => {
  it("成功路径：状态更新为 stopped", async () => {
    mockSessionFindFirst.mockResolvedValue({
      id: "db-1",
      sessionId: "sess-1",
      workspaceId: "ws-test-123",
      userId: "u-test-123",
      profileId: "prof-1",
      status: "running",
      workflowRunId: null,
      expiresAt: new Date(),
    })
    mockSessionUpdate.mockResolvedValue({
      sessionId: "sess-1",
      status: "stopped",
      stoppedAt: new Date(),
      stopReason: "user_delete_endpoint",
    })

    const response = await callDelete("sess-1")
    expect(response.status).toBe(200)
  })

  it("session 不存在 → 404", async () => {
    mockSessionFindFirst.mockResolvedValue(null)
    const response = await callDelete("missing")
    expect(response.status).toBe(404)
  })

  it("已 stopped 状态 → 409", async () => {
    mockSessionFindFirst.mockResolvedValue({
      id: "db-1",
      sessionId: "sess-1",
      workspaceId: "ws-test-123",
      userId: "u-test-123",
      profileId: "prof-1",
      status: "stopped",
      workflowRunId: null,
      expiresAt: new Date(),
    })
    const response = await callDelete("sess-1")
    expect(response.status).toBe(409)
  })
})

/**
 * 2026-09-10 根因回归测试：Cookie 记忆闭环
 *
 * 生产事故：VNC 模式 close() 恒返回 {} → 登录态从未回写 → 每次打开都要重新登录。
 * 审计证据：browser.cookies.persist 最后一条停留在 2026-08-07，此后 30+ 天为 0。
 */
describe("DELETE 路由 —— 登录态回写（Cookie 记忆闭环）", () => {
  const RUNNING_SESSION = {
    id: "db-1",
    sessionId: "sess-1",
    workspaceId: "ws-test-123",
    userId: "u-test-123",
    profileId: "prof-db-1",
    status: "running",
    workflowRunId: null,
    expiresAt: new Date(),
  }

  function registerHandle(overrides: Record<string, unknown>) {
    globalThis.__browserSessionRegistry = new Map([
      [
        "sess-1",
        {
          sessionId: "sess-1",
          workspaceId: "ws-test-123",
          userId: "u-test-123",
          profileId: "prof-db-1",
          browser: { close: vi.fn().mockResolvedValue(undefined) },
          browserSession: { sessionId: "sess-1", ...overrides },
          createdAt: Date.now(),
        } as never,
      ],
    ])
  }

  it("exportStorageState 返回非空 cookie → 回写 BrowserProfile 且响应 cookiesPersisted=true", async () => {
    mockSessionFindFirst.mockResolvedValue(RUNNING_SESSION)
    mockSessionUpdate.mockResolvedValue({
      sessionId: "sess-1",
      status: "stopped",
      stoppedAt: new Date(),
      stopReason: "user_delete_endpoint",
    })
    registerHandle({
      exportStorageState: vi.fn().mockResolvedValue(
        JSON.stringify({ cookies: [{ name: "SID", value: "v", domain: ".example.com", path: "/" }], origins: [] }),
      ),
      close: vi.fn().mockResolvedValue({}),
    })

    const res = await callDelete("sess-1")
    const json = (await res.json()) as { data?: { cookiesPersisted?: boolean } }

    expect(res.status).toBe(200)
    expect(mockProfileUpdate).toHaveBeenCalledTimes(1)
    const updateArgs = mockProfileUpdate.mock.calls[0][0] as {
      where: { id: string }
      data: { encryptedCookies: string }
    }
    expect(updateArgs.where.id).toBe("prof-db-1")
    expect(typeof updateArgs.data.encryptedCookies).toBe("string")
    expect(json.data?.cookiesPersisted).toBe(true)
  })

  it("导出为空 cookie 快照 → 不覆盖已保存登录态（不回写）", async () => {
    mockSessionFindFirst.mockResolvedValue(RUNNING_SESSION)
    mockSessionUpdate.mockResolvedValue({
      sessionId: "sess-1",
      status: "stopped",
      stoppedAt: new Date(),
      stopReason: "user_delete_endpoint",
    })
    registerHandle({
      exportStorageState: vi.fn().mockResolvedValue(JSON.stringify({ cookies: [], origins: [] })),
      close: vi.fn().mockResolvedValue({}),
    })

    const res = await callDelete("sess-1")
    const json = (await res.json()) as { data?: { cookiesPersisted?: boolean } }

    expect(res.status).toBe(200)
    expect(mockProfileUpdate).not.toHaveBeenCalled()
    expect(json.data?.cookiesPersisted).toBe(false)
  })

  it("会话仅有 close() 返回 storageState（旧实现）→ 仍能回写（向后兼容）", async () => {
    mockSessionFindFirst.mockResolvedValue(RUNNING_SESSION)
    mockSessionUpdate.mockResolvedValue({
      sessionId: "sess-1",
      status: "stopped",
      stoppedAt: new Date(),
      stopReason: "user_delete_endpoint",
    })
    registerHandle({
      close: vi.fn().mockResolvedValue({
        storageState: JSON.stringify({ cookies: [{ name: "a", value: "b", domain: ".x.com", path: "/" }] }),
      }),
    })

    const res = await callDelete("sess-1")
    expect(res.status).toBe(200)
    expect(mockProfileUpdate).toHaveBeenCalledTimes(1)
  })

  it("关闭时调用 stopCookieCheckpoint（避免周期性定时器泄漏）", async () => {
    mockSessionFindFirst.mockResolvedValue(RUNNING_SESSION)
    mockSessionUpdate.mockResolvedValue({
      sessionId: "sess-1",
      status: "stopped",
      stoppedAt: new Date(),
      stopReason: "user_delete_endpoint",
    })
    const stopCheckpoint = vi.fn()
    registerHandle({
      exportStorageState: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue({}),
    })
    const handle = globalThis.__browserSessionRegistry!.get("sess-1")!
    ;(handle as unknown as { stopCookieCheckpoint?: () => void }).stopCookieCheckpoint = stopCheckpoint

    await callDelete("sess-1")
    expect(stopCheckpoint).toHaveBeenCalledTimes(1)
  })
})
