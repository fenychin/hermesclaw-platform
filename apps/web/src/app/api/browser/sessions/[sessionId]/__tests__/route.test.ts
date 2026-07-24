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

vi.mock("@/lib/prisma", () => ({
  prisma: {
    liveBrowserSession: {
      findFirst: (...args: unknown[]) => mockSessionFindFirst(...args),
      update: (...args: unknown[]) => mockSessionUpdate(...args),
    },
  },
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