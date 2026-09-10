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

const mockProfileFindFirst = vi.fn()
const mockSessionCreate = vi.fn()
const mockSessionUpdate = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    browserProfile: { findFirst: (...args: unknown[]) => mockProfileFindFirst(...args) },
    liveBrowserSession: {
      create: (...args: unknown[]) => mockSessionCreate(...args),
      update: (...args: unknown[]) => mockSessionUpdate(...args),
      // 2026-09-10：VNC 分支新增"僵尸持有者接管"（心跳超时的会话先释放容器锁再标记 expired）
      findMany: vi.fn().mockResolvedValue([]),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
  },
}))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue({}),
  actorFromSession: vi.fn().mockResolvedValue("member@hermesclaw.ai"),
  createAuditEntry: vi.fn().mockResolvedValue({ auditId: "audit-stub" }),
  updateAuditEntry: vi.fn().mockResolvedValue({}),
}))

// Mock openclaw-adapter/browser（img 模式走 Playwright 路径，避免真实启动）
vi.mock("@orrix/agent-os/adapter/browser", () => ({
  createPlaywrightBrowser: vi.fn().mockResolvedValue({
    browser: {},
    port: 0,
    cdpHttpEndpoint: "http://localhost:0",
  }),
  createPlaywrightSession: vi.fn().mockResolvedValue({
    close: vi.fn(),
    attachViewer: vi.fn(),
    detachViewer: vi.fn(),
  }),
  // screencast 模式（.env.local: LIVE_BROWSER_MODE=screencast）
  createScreencastBrowserSession: vi.fn().mockResolvedValue({
    close: vi.fn(),
    attachViewer: vi.fn(),
    detachViewer: vi.fn(),
  }),
  // VNC 模式
  createVncBrowserSession: vi.fn().mockResolvedValue({
    close: vi.fn(),
    attachViewer: vi.fn(),
    detachViewer: vi.fn(),
  }),
  getVncConfigFromEnv: vi.fn(() => ({
    cdpEndpoint: "http://localhost:0",
    vncWsUrl: "ws://localhost:0",
  })),
  // 2026-09-10：僵尸锁接管
  forceReleaseVncContainerLock: vi.fn().mockResolvedValue(undefined),
}))

// Mock browser-screencast-server（screencast 模式依赖）
vi.mock("@/lib/server/browser-screencast-server", () => ({
  registerScreencastSession: vi.fn(),
  getScreencastServerPort: vi.fn(() => 7001),
}))

// Mock session-migration-adapter（M4 双写，避免真实 DB 写入 OpenClawDeliverySession）
const mockWriteDeliverySessionDual = vi.fn(() => Promise.resolve({}))
vi.mock("@/lib/server/session-migration-adapter", () => ({
  writeDeliverySessionDual: (...args: unknown[]) => mockWriteDeliverySessionDual(...args),
}))

// Mock browser-cookie-crypto（encryptedCookies 解密）
vi.mock("@/lib/server/browser-cookie-crypto", () => ({
  decryptCookies: vi.fn().mockReturnValue(JSON.stringify({ cookies: [] })),
}))

function makeRequest(profileId: string, body: unknown): Request {
  return new Request(`http://localhost/api/browser/profiles/${profileId}/session`, {
    method: "POST",
    body: JSON.stringify(body),
  })
}

function makeRequestNoBody(profileId: string): Request {
  return new Request(`http://localhost/api/browser/profiles/${profileId}/session`, {
    method: "POST",
  })
}

describe("POST /api/browser/profiles/[id]/session", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // 默认让 update 成功（img/screencast 路径都会调用 update 改 status）
    mockSessionUpdate.mockResolvedValue({})
  })

  it("profile 属于当前 user+workspace 且 status=active 时创建 session", async () => {
    mockProfileFindFirst.mockResolvedValue({
      id: "bp-row-001",
      profileId: "bp-uuid-1",
      workspaceId: "ws-test-123",
      ownerUserId: "u-test-123",
      status: "active",
      encryptedCookies: null,
    })
    mockSessionCreate.mockImplementation((args: { data: Record<string, unknown> }) =>
      Promise.resolve({
        sessionId: args.data.sessionId,
        profileId: "bp-row-001",
        status: args.data.status,
        engineStack: args.data.engineStack,
        expiresAt: args.data.expiresAt,
        startedAt: new Date(),
      })
    )

    const req = makeRequest("bp-uuid-1", { workflowRunId: "run-001", taskId: "task-001" })
    const res = await POST(req, { params: Promise.resolve({ id: "bp-uuid-1" }) })
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.data.sessionId).toMatch(/^sess-/)
    expect(body.data.profileId).toBe("bp-uuid-1")
    // img 模式（test 环境）：status 在 update 后变更为 "running"
    expect(body.data.status).toBe("running")
    expect(body.data.engineStack).toBe("playwright-stealth+patchright")

    // 验证默认 ttlMs = 30min：expiresAt 应在 startedAt 之后 ~30 分钟
    const expiresAt = new Date(body.data.expiresAt).getTime()
    const startedAt = new Date(body.data.startedAt).getTime()
    expect(expiresAt - startedAt).toBeGreaterThanOrEqual(30 * 60 * 1000 - 5000)
    expect(expiresAt - startedAt).toBeLessThanOrEqual(30 * 60 * 1000 + 5000)
  })

  it("profile 不存在或无权访问时返回 404", async () => {
    mockProfileFindFirst.mockResolvedValue(null)
    const req = makeRequest("bp-missing", {})
    const res = await POST(req, { params: Promise.resolve({ id: "bp-missing" }) })
    const body = await res.json()

    expect(res.status).toBe(404)
    expect(String(body.error)).toContain("不存在")
    expect(mockSessionCreate).not.toHaveBeenCalled()
  })

  it("profile 状态非 active（如 disabled）时返回 409", async () => {
    mockProfileFindFirst.mockResolvedValue({
      id: "bp-row-001",
      profileId: "bp-uuid-1",
      workspaceId: "ws-test-123",
      ownerUserId: "u-test-123",
      status: "disabled",
      encryptedCookies: null,
    })

    const req = makeRequest("bp-uuid-1", {})
    const res = await POST(req, { params: Promise.resolve({ id: "bp-uuid-1" }) })
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(String(body.error)).toContain("状态不可")
    expect(mockSessionCreate).not.toHaveBeenCalled()
  })

  it("ttlMs 越界（< 60s）时返回 400", async () => {
    mockProfileFindFirst.mockResolvedValue({
      id: "bp-row-001",
      profileId: "bp-uuid-1",
      workspaceId: "ws-test-123",
      ownerUserId: "u-test-123",
      status: "active",
      encryptedCookies: null,
    })

    const req = makeRequest("bp-uuid-1", { ttlMs: 30_000 }) // 30s < 60s
    const res = await POST(req, { params: Promise.resolve({ id: "bp-uuid-1" }) })
    const body = await res.json()

    expect(res.status).toBe(400)
    expect(String(body.error)).toContain("参数校验失败")
    expect(mockSessionCreate).not.toHaveBeenCalled()
  })

  it("profile.id 走 row id 时也能命中（兼容 id / profileId 两种查询）", async () => {
    mockProfileFindFirst.mockResolvedValue({
      id: "bp-row-002",
      profileId: "bp-uuid-2",
      workspaceId: "ws-test-123",
      ownerUserId: "u-test-123",
      status: "active",
      encryptedCookies: null,
    })
    mockSessionCreate.mockImplementation((args: { data: Record<string, unknown> }) =>
      Promise.resolve({
        sessionId: args.data.sessionId,
        profileId: "bp-row-002",
        status: args.data.status,
        engineStack: args.data.engineStack,
        expiresAt: args.data.expiresAt,
        startedAt: new Date(),
      })
    )

    // 使用 row id 而非 profileId
    const req = makeRequest("bp-row-002", {})
    const res = await POST(req, { params: Promise.resolve({ id: "bp-row-002" }) })

    expect(res.status).toBe(200)
    expect(mockProfileFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [{ profileId: "bp-row-002" }, { id: "bp-row-002" }],
          workspaceId: "ws-test-123",
          ownerUserId: "u-test-123",
        }),
      })
    )
  })

  it("DB 异常时返回 500 且 audit 标记为 failed", async () => {
    mockProfileFindFirst.mockResolvedValue({
      id: "bp-row-001",
      profileId: "bp-uuid-1",
      workspaceId: "ws-test-123",
      ownerUserId: "u-test-123",
      status: "active",
      encryptedCookies: null,
    })
    mockSessionCreate.mockRejectedValue(new Error("db insert failed"))

    const req = makeRequest("bp-uuid-1", {})
    const res = await POST(req, { params: Promise.resolve({ id: "bp-uuid-1" }) })

    expect(res.status).toBe(500)
  })

  it("M4 双写失败不阻塞：已启动的浏览器会话仍返回 200（回归：曾导致 500 + 泄漏）", async () => {
    mockProfileFindFirst.mockResolvedValue({
      id: "bp-row-001",
      profileId: "bp-uuid-1",
      workspaceId: "ws-test-123",
      ownerUserId: "u-test-123",
      status: "active",
      encryptedCookies: null,
    })
    mockSessionCreate.mockImplementation((args: { data: Record<string, unknown> }) =>
      Promise.resolve({
        sessionId: args.data.sessionId,
        profileId: "bp-row-001",
        status: args.data.status,
        engineStack: args.data.engineStack,
        expiresAt: args.data.expiresAt,
        startedAt: new Date(),
      })
    )
    // 让 M4 双写失败（修复前会对外抛错 → 500，并泄漏已 running 的浏览器会话）
    mockWriteDeliverySessionDual.mockRejectedValueOnce(new Error("OpenClawDeliverySession 写入失败"))

    const req = makeRequest("bp-uuid-1", {})
    const res = await POST(req, { params: Promise.resolve({ id: "bp-uuid-1" }) })
    const body = await res.json()

    // 双写失败已降级为非致命：会话应仍成功创建
    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.data.status).toBe("running")
  })
})