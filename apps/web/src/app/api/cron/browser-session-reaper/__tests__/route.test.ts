// @vitest-environment node
/**
 * Browser Session Reaper 单测（2026-09-10 P0-4）
 *
 * 覆盖：
 * 1. 无过期会话 → 返回 0 计数且不写库
 * 2. 有过期会话（registry 有句柄）→ 先 closeAndPersist 再标 expired（顺序：回写优先）
 * 3. registry 僵尸句柄（DB 已终态）→ 被关闭回收
 * 4. cron 鉴权失败 → 直接返回鉴权错误响应，不扫库
 */

import { describe, it, expect, vi, beforeEach } from "vitest"
import { GET } from "../route"

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue({}),
}))

vi.mock("@/lib/server/system-workspace", () => ({
  SYSTEM_WORKSPACE_ID: "ws-system",
}))

vi.mock("@/lib/server/cron-auth", () => ({
  verifyCronSecret: vi.fn(() => null),
}))

vi.mock("@/lib/server/browser-screencast-server", () => ({
  unregisterScreencastSession: vi.fn(),
}))

const mockCloseAndPersist = vi.fn()
vi.mock("@/lib/server/browser/session-lifecycle", () => ({
  closeAndPersistBrowserSession: (...args: unknown[]) => mockCloseAndPersist(...args),
}))

const mockFindMany = vi.fn()
const mockFindFirst = vi.fn()
const mockUpdate = vi.fn()
vi.mock("@/lib/prisma", () => ({
  prisma: {
    liveBrowserSession: {
      findMany: (...args: unknown[]) => mockFindMany(...args),
      findFirst: (...args: unknown[]) => mockFindFirst(...args),
      update: (...args: unknown[]) => mockUpdate(...args),
    },
  },
}))

import { verifyCronSecret } from "@/lib/server/cron-auth"

function expiredSession(overrides: Record<string, unknown> = {}) {
  return {
    id: "db-1",
    sessionId: "sess-expired",
    profileId: "prof-db-1",
    workspaceId: "ws-1",
    userId: "u-1",
    status: "starting",
    expiresAt: new Date(Date.now() - 10 * 60 * 1000),
    profile: { profileId: "bp-1", ownerUserId: "u-1", workspaceId: "ws-1" },
    ...overrides,
  }
}

function registerHandle(sessionId: string, ageMs = 10 * 60 * 1000) {
  const registry = globalThis.__browserSessionRegistry ?? new Map()
  registry.set(sessionId, {
    sessionId,
    workspaceId: "ws-1",
    userId: "u-1",
    profileId: "prof-db-1",
    browser: { close: vi.fn().mockResolvedValue(undefined) },
    browserSession: { sessionId },
    createdAt: Date.now() - ageMs,
  } as never)
  globalThis.__browserSessionRegistry = registry
}

beforeEach(() => {
  vi.clearAllMocks()
  mockFindMany.mockReset().mockResolvedValue([])
  mockFindFirst.mockReset().mockResolvedValue(null)
  mockUpdate.mockReset().mockResolvedValue({})
  mockCloseAndPersist.mockReset().mockResolvedValue({
    cookiesPersisted: true,
    cookieCount: 3,
    closed: true,
  })
  globalThis.__browserSessionRegistry = undefined
})

describe("GET /api/cron/browser-session-reaper", () => {
  it("无过期会话 → 计数全 0，不写库、不关闭", async () => {
    const res = await GET(new Request("http://test/api/cron/browser-session-reaper"))
    const body = (await res.json()) as { ok?: boolean; data?: Record<string, number> }

    expect(res.status).toBe(200)
    expect(body.data?.scanned).toBe(0)
    expect(body.data?.expired).toBe(0)
    expect(mockCloseAndPersist).not.toHaveBeenCalled()
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it("有过期会话 → 先回写登录态再标记 expired，并计入统计", async () => {
    globalThis.__browserSessionRegistry = undefined
    mockFindMany.mockResolvedValue([expiredSession()])
    registerHandle("sess-expired")

    const res = await GET(new Request("http://test/api/cron/browser-session-reaper"))
    const body = (await res.json()) as { data?: Record<string, number> }

    expect(res.status).toBe(200)
    expect(body.data?.expired).toBe(1)
    expect(body.data?.closed).toBe(1)
    expect(body.data?.cookiesPersisted).toBe(1)

    // 关闭调用必须带上 reaper_expired 原因 + profile 归属（cookie 加解密 key 依据）
    expect(mockCloseAndPersist).toHaveBeenCalledTimes(1)
    const arg = mockCloseAndPersist.mock.calls[0][0] as {
      reason: string
      ownerUserId: string
      profileId: string
    }
    expect(arg.reason).toBe("reaper_expired")
    expect(arg.ownerUserId).toBe("u-1")
    expect(arg.profileId).toBe("bp-1")

    const updateArg = mockUpdate.mock.calls[0][0] as { data: { status: string; stopReason: string } }
    expect(updateArg.data.status).toBe("expired")
    expect(updateArg.data.stopReason).toBe("reaper_expired")
  })

  it("registry 僵尸句柄（DB 已 stopped）→ 回收关闭", async () => {
    mockFindMany.mockResolvedValue([])
    registerHandle("sess-zombie")
    mockFindFirst.mockResolvedValue({
      id: "db-2",
      sessionId: "sess-zombie",
      status: "stopped",
      profileId: "prof-db-1",
      workspaceId: "ws-1",
      userId: "u-1",
      expiresAt: new Date(Date.now() - 60_000),
      profile: { profileId: "bp-1", ownerUserId: "u-1", workspaceId: "ws-1" },
    })

    const res = await GET(new Request("http://test/api/cron/browser-session-reaper"))
    const body = (await res.json()) as { data?: Record<string, number> }

    expect(body.data?.zombieHandlesClosed).toBe(1)
    expect(mockCloseAndPersist).toHaveBeenCalledTimes(1)
    const arg = mockCloseAndPersist.mock.calls[0][0] as { reason: string }
    expect(arg.reason).toBe("reaper_zombie_handle")
  })

  it("cron 鉴权失败 → 直接返回鉴权响应，不扫库", async () => {
    vi.mocked(verifyCronSecret).mockReturnValueOnce(
      new Response(JSON.stringify({ success: false, error: "unauthorized" }), { status: 401 }) as never,
    )

    const res = await GET(new Request("http://test/api/cron/browser-session-reaper"))
    expect(res.status).toBe(401)
    expect(mockFindMany).not.toHaveBeenCalled()
  })
})
