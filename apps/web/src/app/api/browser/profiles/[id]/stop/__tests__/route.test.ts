// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest"
import { POST } from "../route"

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
    // 2026-09-10：stop 路由新增 profile 反查 + 登录态回写（与 DELETE 路由统一收尾逻辑）
    browserProfile: {
      findUnique: (...args: unknown[]) => mockProfileFindUnique(...args),
      update: (...args: unknown[]) => mockProfileUpdate(...args),
    },
  },
}))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue({}),
  actorFromSession: vi.fn().mockResolvedValue("member@hermesclaw.ai"),
  createAuditEntry: vi.fn().mockResolvedValue({ auditId: "audit-stub" }),
  updateAuditEntry: vi.fn().mockResolvedValue({}),
}))

function makeRequest(body: unknown): Request {
  return new Request("http://localhost/api/browser/profiles/bp-uuid-1/stop", {
    method: "POST",
    body: JSON.stringify(body),
  })
}

function baseSession(overrides: Record<string, unknown> = {}) {
  return {
    id: "sess-row-001",
    sessionId: "sess-uuid-001",
    profileId: "bp-row-001",
    workspaceId: "ws-test-123",
    userId: "u-test-123",
    workflowRunId: null,
    taskId: null,
    status: "running",
    engineStack: "playwright-stealth+patchright",
    startedAt: new Date(),
    expiresAt: new Date(Date.now() + 30 * 60 * 1000),
    stoppedAt: null,
    stopReason: null,
    ...overrides,
  }
}

describe("POST /api/browser/profiles/[id]/stop", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSessionUpdate.mockImplementation((args: { where: { id: string }; data: Record<string, unknown> }) =>
      Promise.resolve({
        id: args.where.id,
        sessionId: "sess-uuid-001",
        status: args.data.status,
        stoppedAt: args.data.stoppedAt,
        stopReason: args.data.stopReason,
        workflowRunId: null,
      })
    )
  })

  it("running 状态停止成功，audit 写入", async () => {
    mockSessionFindFirst.mockResolvedValue(baseSession({ status: "running" }))

    const req = makeRequest({ sessionId: "sess-uuid-001", stopReason: "任务完成" })
    const res = await POST(req, { params: Promise.resolve({ id: "bp-uuid-1" }) })
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.data.status).toBe("stopped")
    expect(body.data.stopReason).toBe("任务完成")
    expect(body.data.stoppedAt).toBeDefined()

    expect(mockSessionUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "sess-row-001" },
        data: expect.objectContaining({
          status: "stopped",
          stopReason: "任务完成",
        }),
      })
    )
  })

  it("starting / idle 状态也允许常规停止（STOPPABLE_STATUSES）", async () => {
    mockSessionFindFirst.mockResolvedValue(baseSession({ status: "starting" }))

    const req = makeRequest({ sessionId: "sess-uuid-001", stopReason: "提前终止" })
    const res = await POST(req, { params: Promise.resolve({ id: "bp-uuid-1" }) })

    expect(res.status).toBe(200)
    expect(mockSessionUpdate).toHaveBeenCalledTimes(1)
  })

  it("stopped / expired / failed 状态返回 409（不可重复停止）", async () => {
    for (const status of ["stopped", "expired", "failed"]) {
      vi.clearAllMocks()
      mockSessionFindFirst.mockResolvedValue(baseSession({ status }))
      const req = makeRequest({ sessionId: "sess-uuid-001", stopReason: "test" })
      const res = await POST(req, { params: Promise.resolve({ id: "bp-uuid-1" }) })
      const body = await res.json()

      expect(res.status).toBe(409)
      expect(String(body.error)).toContain("已处于终止状态")
      expect(mockSessionUpdate).not.toHaveBeenCalled()
    }
  })

  it("force=true 允许停止非 STOPPABLE_STATUSES 状态", async () => {
    mockSessionFindFirst.mockResolvedValue(baseSession({ status: "pending" }))

    const req = makeRequest({ sessionId: "sess-uuid-001", stopReason: "强制终止", force: true })
    const res = await POST(req, { params: Promise.resolve({ id: "bp-uuid-1" }) })

    expect(res.status).toBe(200)
    expect(mockSessionUpdate).toHaveBeenCalledTimes(1)
  })

  it("非 STOPPABLE_STATUSES 状态且未传 force 时返回 409", async () => {
    mockSessionFindFirst.mockResolvedValue(baseSession({ status: "pending" }))

    const req = makeRequest({ sessionId: "sess-uuid-001", stopReason: "test" })
    const res = await POST(req, { params: Promise.resolve({ id: "bp-uuid-1" }) })
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(String(body.error)).toContain("force=true")
    expect(mockSessionUpdate).not.toHaveBeenCalled()
  })

  it("session 不存在或不属于当前 user+workspace 时返回 404", async () => {
    mockSessionFindFirst.mockResolvedValue(null)

    const req = makeRequest({ sessionId: "sess-other", stopReason: "test" })
    const res = await POST(req, { params: Promise.resolve({ id: "bp-uuid-1" }) })
    const body = await res.json()

    expect(res.status).toBe(404)
    expect(String(body.error)).toContain("不存在")
  })

  it("缺 sessionId 或 stopReason 时返回 400", async () => {
    const req1 = makeRequest({ stopReason: "test" })
    const res1 = await POST(req1, { params: Promise.resolve({ id: "bp-uuid-1" }) })
    expect(res1.status).toBe(400)

    const req2 = makeRequest({ sessionId: "sess-uuid-001" })
    const res2 = await POST(req2, { params: Promise.resolve({ id: "bp-uuid-1" }) })
    expect(res2.status).toBe(400)
  })

  it("请求体为空时返回 400", async () => {
    const req = new Request("http://localhost/api/browser/profiles/bp-uuid-1/stop", {
      method: "POST",
    })
    const res = await POST(req, { params: Promise.resolve({ id: "bp-uuid-1" }) })
    const body = await res.json()

    expect(res.status).toBe(400)
    expect(String(body.error)).toContain("请求体无效")
  })

  it("DB update 异常时返回 500", async () => {
    mockSessionFindFirst.mockResolvedValue(baseSession({ status: "running" }))
    mockSessionUpdate.mockRejectedValue(new Error("db update failed"))

    const req = makeRequest({ sessionId: "sess-uuid-001", stopReason: "test" })
    const res = await POST(req, { params: Promise.resolve({ id: "bp-uuid-1" }) })

    expect(res.status).toBe(500)
  })
})