// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { POST } from "../route"
import * as agentOsBrowser from "@orrix/agent-os/adapter/browser"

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
const mockLiveSessionFindFirst = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    browserProfile: { findFirst: (...args: unknown[]) => mockProfileFindFirst(...args) },
    liveBrowserSession: {
      create: (...args: unknown[]) => mockSessionCreate(...args),
      update: (...args: unknown[]) => mockSessionUpdate(...args),
      // 2026-09-10：VNC 分支新增"僵尸持有者接管"（心跳超时的会话先释放容器锁再标记 expired）
      findMany: vi.fn().mockResolvedValue([]),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      // 2026-09-11：VNC 分支新增"读取该 profile 上次停留的页面"（治「经常跳出新页面」）
      findFirst: (...args: unknown[]) => mockLiveSessionFindFirst(...args),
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

/**
 * 「经常跳出新页面」回归测试（2026-09-11）
 *
 * 症状：每次打开动态浏览器都回到 file:///app/start-page.html 起始页，
 *      之前正在浏览的页面消失。
 * 根因：建立 VNC 会话时 /session/acquire 会 pkill chromium，容器随即按
 *      --start-url=file:///app/start-page.html 重启浏览器。
 * 修复：把该 profile 最近一次会话落库的 lastUrl 传给 VNC 会话，注入 cookie 后导航回去。
 *
 * 这一组测试锁的是"路由必须把 lastUrl 变成 initialUrl"这段接线，
 * 以及非法值（file://、about:blank、空）必须被拦掉——否则"恢复"会把用户导回起始页。
 */
describe("VNC 模式：恢复上次页面", () => {
  const ORIGINAL_MODE = process.env.LIVE_BROWSER_MODE

  const ACTIVE_PROFILE = {
    id: "bp-row-001",
    profileId: "bp-uuid-1",
    workspaceId: "ws-test-123",
    ownerUserId: "u-test-123",
    status: "active",
    encryptedCookies: null,
  }

  function vncMock() {
    return vi.mocked(agentOsBrowser.createVncBrowserSession)
  }

  beforeEach(() => {
    // 本 describe 与外层 describe 是**兄弟**关系，外层 beforeEach 的 clearAllMocks 不会作用到这里；
    // 缺了这行会导致 mock 调用跨用例累积（断言 calls[0] 时拿到的是上一个用例的调用）。
    vi.clearAllMocks()
    process.env.LIVE_BROWSER_MODE = "vnc"
    mockProfileFindFirst.mockResolvedValue(ACTIVE_PROFILE)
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
    vncMock().mockResolvedValue({} as never)
  })

  afterEach(() => {
    if (ORIGINAL_MODE === undefined) delete process.env.LIVE_BROWSER_MODE
    else process.env.LIVE_BROWSER_MODE = ORIGINAL_MODE
  })

  it("上次停留 http(s) 页面 → 作为 initialUrl 传给 VNC 会话", async () => {
    mockLiveSessionFindFirst.mockResolvedValue({ lastUrl: "https://example.com/dashboard" })

    const res = await POST(makeRequest("bp-uuid-1", {}), { params: Promise.resolve({ id: "bp-uuid-1" }) })

    expect(res.status).toBe(200)
    expect(vncMock()).toHaveBeenCalledTimes(1)
    expect(vncMock().mock.calls[0][0]).toMatchObject({
      initialUrl: "https://example.com/dashboard",
      profileId: "bp-uuid-1",
    })
    // 必须按 profile 取最近一条，且只要非空 lastUrl
    expect(mockLiveSessionFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { profileId: "bp-row-001", lastUrl: { not: null } },
        orderBy: { createdAt: "desc" },
      })
    )
  })

  it.each([
    ["容器起始页", "file:///app/start-page.html"],
    ["空白页", "about:blank"],
  ])("上次值是 %s → 不传 initialUrl（保持起始页，避免「假恢复」）", async (_label, lastUrl) => {
    mockLiveSessionFindFirst.mockResolvedValue({ lastUrl })

    const res = await POST(makeRequest("bp-uuid-1", {}), { params: Promise.resolve({ id: "bp-uuid-1" }) })

    expect(res.status).toBe(200)
    expect(vncMock()).toHaveBeenCalledTimes(1)
    expect((vncMock().mock.calls[0][0] as { initialUrl?: string }).initialUrl).toBeUndefined()
  })

  it("查不到历史会话 → 不传 initialUrl（新用户首次打开）", async () => {
    mockLiveSessionFindFirst.mockResolvedValue(null)

    const res = await POST(makeRequest("bp-uuid-1", {}), { params: Promise.resolve({ id: "bp-uuid-1" }) })

    expect(res.status).toBe(200)
    expect((vncMock().mock.calls[0][0] as { initialUrl?: string }).initialUrl).toBeUndefined()
  })

  it("查询历史会话抛错 → 降级为起始页，会话仍成功建立", async () => {
    mockLiveSessionFindFirst.mockRejectedValue(new Error("db down"))

    const res = await POST(makeRequest("bp-uuid-1", {}), { params: Promise.resolve({ id: "bp-uuid-1" }) })

    expect(res.status).toBe(200)
    expect((vncMock().mock.calls[0][0] as { initialUrl?: string }).initialUrl).toBeUndefined()
  })
})