// @vitest-environment node
/**
 * 会话关闭收尾单测（2026-09-11 增补 lastUrl 部分）
 *
 * 关注点：关闭面板是最常见的"离开"方式，而周期 checkpoint 最长有 15s 延迟 ——
 * 用户"看完就关"完全可能落在两次 checkpoint 之间。因此必须在 close() **之前**
 * 抓取 currentUrl 并落库，否则「重开面板恢复上次页面」会恢复到更早的页面。
 *
 * close() 之后再读 currentUrl 是无效的：VNC 模式下 close 会断开 CDP 连接。
 */

import { describe, it, expect, vi, beforeEach } from "vitest"
import { closeAndPersistBrowserSession } from "../session-lifecycle"

vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue({}),
}))

const mockProfileUpdate = vi.fn()
const mockLiveUpdateMany = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    browserProfile: { update: (...args: unknown[]) => mockProfileUpdate(...args) },
    liveBrowserSession: { updateMany: (...args: unknown[]) => mockLiveUpdateMany(...args) },
  },
}))

const BASE = {
  sessionId: "sess-close-1",
  profileDbId: "prof-db-1",
  profileId: "bp-1",
  workspaceId: "ws-test-123",
  ownerUserId: "u-test-123",
  reason: "session_close",
}

function nonEmptyStorageState(): string {
  return JSON.stringify({
    cookies: [{ name: "SID", value: "v1", domain: ".example.com", path: "/" }],
    origins: [],
  })
}

beforeEach(() => {
  mockProfileUpdate.mockReset().mockResolvedValue({})
  mockLiveUpdateMany.mockReset().mockResolvedValue({ count: 1 })
})

describe("closeAndPersistBrowserSession × lastUrl", () => {
  it("关闭前抓取 currentUrl 并落库（补上周期 checkpoint 的 15s 空档）", async () => {
    const browserSession = {
      currentUrl: "https://example.com/keep",
      exportStorageState: vi.fn(async () => nonEmptyStorageState()),
      close: vi.fn(async () => ({})),
    }
    const registry = new Map<string, unknown>([["sess-close-1", { stub: true }]])

    const res = await closeAndPersistBrowserSession({
      ...BASE,
      handle: { sessionId: BASE.sessionId, browserSession },
      registry,
    })

    expect(res.closed).toBe(true)
    expect(res.cookiesPersisted).toBe(true)
    expect(mockLiveUpdateMany).toHaveBeenCalledTimes(1)
    expect(mockLiveUpdateMany.mock.calls[0][0]).toMatchObject({
      where: { sessionId: "sess-close-1" },
      data: { lastUrl: "https://example.com/keep" },
    })
    // registry 必须清理，避免句柄泄漏
    expect(registry.size).toBe(0)
  })

  it("currentUrl 是容器起始页 / 空白页 → 不落库（避免「假恢复」）", async () => {
    for (const currentUrl of ["file:///app/start-page.html", "about:blank"]) {
      mockLiveUpdateMany.mockClear()
      await closeAndPersistBrowserSession({
        ...BASE,
        handle: {
          sessionId: BASE.sessionId,
          browserSession: {
            currentUrl,
            exportStorageState: vi.fn(async () => nonEmptyStorageState()),
            close: vi.fn(async () => ({})),
          },
        },
      })
      expect(mockLiveUpdateMany).not.toHaveBeenCalled()
    }
  })

  it("会话无 currentUrl（img/screencast 模式）→ 不落库也不抛错", async () => {
    const res = await closeAndPersistBrowserSession({
      ...BASE,
      handle: {
        sessionId: BASE.sessionId,
        browserSession: {
          exportStorageState: vi.fn(async () => nonEmptyStorageState()),
          close: vi.fn(async () => ({})),
        },
      },
    })

    expect(res.closed).toBe(true)
    expect(mockLiveUpdateMany).not.toHaveBeenCalled()
  })

  it("handle 缺失（容器重启 / 多 worker）→ 不抛错且不写 URL", async () => {
    const res = await closeAndPersistBrowserSession({ ...BASE, handle: undefined })

    expect(res.closed).toBe(false)
    expect(mockLiveUpdateMany).not.toHaveBeenCalled()
  })

  it("cookie 快照为空时仍然记录 lastUrl（未登录也可能只是浏览页面）", async () => {
    await closeAndPersistBrowserSession({
      ...BASE,
      handle: {
        sessionId: BASE.sessionId,
        browserSession: {
          currentUrl: "https://example.com/browse-only",
          exportStorageState: vi.fn(async () => JSON.stringify({ cookies: [], origins: [] })),
          close: vi.fn(async () => ({})),
        },
      },
    })

    // 空快照不覆盖已有登录态
    expect(mockProfileUpdate).not.toHaveBeenCalled()
    // 但 URL 仍要落库（两者相互独立）
    expect(mockLiveUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { lastUrl: "https://example.com/browse-only" } })
    )
  })
})
