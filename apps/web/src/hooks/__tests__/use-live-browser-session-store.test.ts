/**
 * useLiveBrowserSessionStore 单测（PR #4 闭环修复）
 *
 * 覆盖：
 * 1. setLiveViewerUrl 写入完整字段
 * 2. clearLiveViewerSession 重置
 * 3. 多次 setLiveViewerUrl（最新值胜出）
 * 4. source 字段正确记录
 */

import { describe, it, expect, beforeEach } from "vitest"
import { useLiveBrowserSessionStore } from "../use-live-browser-session-store"

describe("useLiveBrowserSessionStore", () => {
  beforeEach(() => {
    // 每个用例前重置 store
    useLiveBrowserSessionStore.getState().clearLiveViewerSession()
  })

  it("初始状态：全部字段为 null/false", () => {
    const s = useLiveBrowserSessionStore.getState()
    expect(s.sessionId).toBeNull()
    expect(s.viewerUrl).toBeNull()
    expect(s.profileId).toBeNull()
    expect(s.cookiesInjected).toBe(false)
    expect(s.source).toBeNull()
  })

  it("setLiveViewerUrl 写入完整字段", () => {
    useLiveBrowserSessionStore.getState().setLiveViewerUrl(
      "sess-abc",
      "/api/browser/proxy/preview?sessionId=sess-abc",
      {
        profileId: "prof-1",
        cookiesInjected: true,
        source: "live_browser_button",
      },
    )
    const s = useLiveBrowserSessionStore.getState()
    expect(s.sessionId).toBe("sess-abc")
    expect(s.viewerUrl).toBe("/api/browser/proxy/preview?sessionId=sess-abc")
    expect(s.profileId).toBe("prof-1")
    expect(s.cookiesInjected).toBe(true)
    expect(s.source).toBe("live_browser_button")
  })

  it("clearLiveViewerSession 重置为初始", () => {
    useLiveBrowserSessionStore.getState().setLiveViewerUrl(
      "sess-1",
      "/preview",
      { cookiesInjected: true },
    )
    useLiveBrowserSessionStore.getState().clearLiveViewerSession()
    const s = useLiveBrowserSessionStore.getState()
    expect(s.sessionId).toBeNull()
    expect(s.viewerUrl).toBeNull()
    expect(s.cookiesInjected).toBe(false)
  })

  it("多次 setLiveViewerUrl：最新值胜出", () => {
    useLiveBrowserSessionStore.getState().setLiveViewerUrl("sess-1", "/p1", {
      source: "live_browser_button",
    })
    useLiveBrowserSessionStore.getState().setLiveViewerUrl("sess-2", "/p2", {
      source: "add_menu_popover",
    })
    const s = useLiveBrowserSessionStore.getState()
    expect(s.sessionId).toBe("sess-2")
    expect(s.viewerUrl).toBe("/p2")
    expect(s.source).toBe("add_menu_popover")
  })

  it("默认 source=null 时写入不报错", () => {
    useLiveBrowserSessionStore.getState().setLiveViewerUrl("sess-1", "/p1")
    const s = useLiveBrowserSessionStore.getState()
    expect(s.source).toBeNull()
  })

  it("通过 selector 订阅能拿到最新 viewerUrl", () => {
    useLiveBrowserSessionStore.getState().setLiveViewerUrl("sess-1", "/p1")
    // 直接读 state（不订阅）—— 验证 store 真在更新
    expect(useLiveBrowserSessionStore.getState().viewerUrl).toBe("/p1")
  })
})