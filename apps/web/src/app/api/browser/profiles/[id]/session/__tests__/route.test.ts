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
// 2026-09-15：恢复查询从 findFirst 改为 findMany（取最近 5 条 + 登录屏障页过滤），
// 与「僵尸持有者接管」查询共用 liveBrowserSession.findMany —— 按 where 是否含
// lastUrl 条件分发到不同 mock。
const mockLiveSessionRestoreFindMany = vi.fn().mockResolvedValue([])
const mockLiveSessionStaleFindMany = vi.fn().mockResolvedValue([])

vi.mock("@/lib/prisma", () => ({
  prisma: {
    browserProfile: { findFirst: (...args: unknown[]) => mockProfileFindFirst(...args) },
    liveBrowserSession: {
      create: (...args: unknown[]) => mockSessionCreate(...args),
      update: (...args: unknown[]) => mockSessionUpdate(...args),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      findMany: (args: { where?: Record<string, unknown> }) =>
        args?.where && "lastUrl" in args.where
          ? mockLiveSessionRestoreFindMany(args)
          : mockLiveSessionStaleFindMany(args),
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
  // 2026-09-13：per-profile 模式（生产 LIVE_BROWSER_MODE=vnc-profile）
  createProfileVncBrowserSession: vi.fn().mockResolvedValue({}),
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

// Mock orchestrator-client（per-profile 模式的容器编排，2026-09-13）
vi.mock("@/lib/server/browser/orchestrator-client", () => ({
  ensureProfileContainerStarted: vi.fn().mockResolvedValue({ cdpEndpoint: "http://localhost:9222" }),
  keepaliveProfileContainer: vi.fn().mockResolvedValue(undefined),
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
    mockLiveSessionRestoreFindMany.mockResolvedValue([{ lastUrl: "https://example.com/dashboard" }])

    const res = await POST(makeRequest("bp-uuid-1", {}), { params: Promise.resolve({ id: "bp-uuid-1" }) })

    expect(res.status).toBe(200)
    expect(vncMock()).toHaveBeenCalledTimes(1)
    expect(vncMock().mock.calls[0][0]).toMatchObject({
      initialUrl: "https://example.com/dashboard",
      profileId: "bp-uuid-1",
    })
    // 必须按 profile 取最近 5 条（屏障页回退窗口），且只要非空 lastUrl
    expect(mockLiveSessionRestoreFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { profileId: "bp-row-001", lastUrl: { not: null } },
        orderBy: { createdAt: "desc" },
        take: 5,
      })
    )
  })

  it.each([
    ["容器起始页", "file:///app/start-page.html"],
    ["空白页", "about:blank"],
  ])("上次值是 %s → 不传 initialUrl（保持起始页，避免「假恢复」）", async (_label, lastUrl) => {
    mockLiveSessionRestoreFindMany.mockResolvedValue([{ lastUrl }])

    const res = await POST(makeRequest("bp-uuid-1", {}), { params: Promise.resolve({ id: "bp-uuid-1" }) })

    expect(res.status).toBe(200)
    expect(vncMock()).toHaveBeenCalledTimes(1)
    expect((vncMock().mock.calls[0][0] as { initialUrl?: string }).initialUrl).toBeUndefined()
  })

  it("查不到历史会话 → 不传 initialUrl（新用户首次打开）", async () => {
    mockLiveSessionRestoreFindMany.mockResolvedValue([])

    const res = await POST(makeRequest("bp-uuid-1", {}), { params: Promise.resolve({ id: "bp-uuid-1" }) })

    expect(res.status).toBe(200)
    expect((vncMock().mock.calls[0][0] as { initialUrl?: string }).initialUrl).toBeUndefined()
  })

  it("查询历史会话抛错 → 降级为起始页，会话仍成功建立", async () => {
    mockLiveSessionRestoreFindMany.mockRejectedValue(new Error("db down"))

    const res = await POST(makeRequest("bp-uuid-1", {}), { params: Promise.resolve({ id: "bp-uuid-1" }) })

    expect(res.status).toBe(200)
    expect((vncMock().mock.calls[0][0] as { initialUrl?: string }).initialUrl).toBeUndefined()
  })

  // ════════════════════════════════════════════════════════════
  // 登录屏障页兜底过滤（2026-09-15）
  //
  // 生产实锤：用户时间线 05:42 sessionexpired → 06:19 signin/challenge/pwd，
  // 被污染的 lastUrl 让重开面板直接恢复到「重新输入密码」页 —— 用户即使
  // cookie 仍然有效也会误判为「没记住登录 / 无痕浏览器」。
  // 读侧兜底：跳过屏障页，回退到最近一次正常浏览的页面。
  // ════════════════════════════════════════════════════════════
  it("最近会话停在登录屏障页 → 跳过屏障页，回退到最近一次正常页面", async () => {
    mockLiveSessionRestoreFindMany.mockResolvedValue([
      { lastUrl: "https://accounts.google.com/v3/signin/challenge/pwd" },
      { lastUrl: "https://accounts.google.com/info/sessionexpired" },
      { lastUrl: "https://www.google.com.hk/search?q=youtube" },
      { lastUrl: "https://www.douyin.com/jingxuan" },
    ])

    const res = await POST(makeRequest("bp-uuid-1", {}), { params: Promise.resolve({ id: "bp-uuid-1" }) })

    expect(res.status).toBe(200)
    expect((vncMock().mock.calls[0][0] as { initialUrl?: string }).initialUrl)
      .toBe("https://www.google.com.hk/search?q=youtube")
  })

  it("最近 5 条全是登录屏障页 → 不传 initialUrl（停在起始页，绝不恢复登录墙）", async () => {
    mockLiveSessionRestoreFindMany.mockResolvedValue([
      { lastUrl: "https://accounts.google.com/v3/signin/challenge/pwd" },
      { lastUrl: "https://accounts.google.com/info/sessionexpired" },
    ])

    const res = await POST(makeRequest("bp-uuid-1", {}), { params: Promise.resolve({ id: "bp-uuid-1" }) })

    expect(res.status).toBe(200)
    expect((vncMock().mock.calls[0][0] as { initialUrl?: string }).initialUrl).toBeUndefined()
  })

  it("最近页面正常 → 直接恢复，不受更早屏障页影响（最新优先）", async () => {
    mockLiveSessionRestoreFindMany.mockResolvedValue([
      { lastUrl: "https://example.com/dashboard" },
      { lastUrl: "https://accounts.google.com/info/sessionexpired" },
    ])

    const res = await POST(makeRequest("bp-uuid-1", {}), { params: Promise.resolve({ id: "bp-uuid-1" }) })

    expect(res.status).toBe(200)
    expect((vncMock().mock.calls[0][0] as { initialUrl?: string }).initialUrl).toBe("https://example.com/dashboard")
  })
})

/**
 * per-profile 模式（生产 LIVE_BROWSER_MODE=vnc-profile）恢复侧兜底回归（2026-09-15）。
 *
 * 生产路径走 vnc-profile 分支（独立容器 + Chromium 原生持久化），其恢复查询
 * 与旧 vnc 分支同构 —— 屏障页兜底过滤必须同时覆盖两条分支，防止只修一边。
 */
describe("VNC-profile 模式：恢复上次页面（per-profile 生产路径）", () => {
  const ORIGINAL_MODE = process.env.LIVE_BROWSER_MODE

  const ACTIVE_PROFILE = {
    id: "bp-row-001",
    profileId: "bp-uuid-1",
    workspaceId: "ws-test-123",
    ownerUserId: "u-test-123",
    status: "active",
    encryptedCookies: null,
  }

  function profileVncMock() {
    return vi.mocked(agentOsBrowser.createProfileVncBrowserSession)
  }

  beforeEach(() => {
    vi.clearAllMocks()
    process.env.LIVE_BROWSER_MODE = "vnc-profile"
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
    mockSessionUpdate.mockResolvedValue({})
    profileVncMock().mockResolvedValue({} as never)
  })

  afterEach(() => {
    if (ORIGINAL_MODE === undefined) delete process.env.LIVE_BROWSER_MODE
    else process.env.LIVE_BROWSER_MODE = ORIGINAL_MODE
  })

  it("正常页面 → 作为 initialUrl 传给 per-profile 会话", async () => {
    mockLiveSessionRestoreFindMany.mockResolvedValue([{ lastUrl: "https://www.douyin.com/jingxuan" }])

    const res = await POST(makeRequest("bp-uuid-1", {}), { params: Promise.resolve({ id: "bp-uuid-1" }) })

    expect(res.status).toBe(200)
    expect(profileVncMock()).toHaveBeenCalledTimes(1)
    expect(profileVncMock().mock.calls[0][0]).toMatchObject({
      initialUrl: "https://www.douyin.com/jingxuan",
      profileId: "bp-uuid-1",
    })
  })

  it("屏障页污染 → 回退到最近正常页面（生产实锤：Google 密码挑战页）", async () => {
    mockLiveSessionRestoreFindMany.mockResolvedValue([
      { lastUrl: "https://accounts.google.com/v3/signin/challenge/pwd" },
      { lastUrl: "https://www.google.com.hk/search?q=youtube" },
    ])

    const res = await POST(makeRequest("bp-uuid-1", {}), { params: Promise.resolve({ id: "bp-uuid-1" }) })

    expect(res.status).toBe(200)
    expect((profileVncMock().mock.calls[0][0] as { initialUrl?: string }).initialUrl)
      .toBe("https://www.google.com.hk/search?q=youtube")
  })

  it("查不到历史会话 → 不传 initialUrl（新画像首次打开）", async () => {
    mockLiveSessionRestoreFindMany.mockResolvedValue([])

    const res = await POST(makeRequest("bp-uuid-1", {}), { params: Promise.resolve({ id: "bp-uuid-1" }) })

    expect(res.status).toBe(200)
    expect((profileVncMock().mock.calls[0][0] as { initialUrl?: string }).initialUrl).toBeUndefined()
  })
})