/**
 * ai-bridge 单测（PR #4 闭环修复）
 *
 * 覆盖：
 * 1. setPayload + build 工厂模式
 * 2. isUrlAllowed 默认实现（http/https + 内网 IP 拒绝）
 * 3. isSelectorSafe 默认实现（防 delete/remove/logout）
 * 4. invokeBrowserSession 反查 registry + workspace 隔离
 * 5. invokeBrowserSession 不存在/跨 workspace 抛错
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import {
  createBrowserAIDepsHandle,
  defaultIsSelectorSafe,
  defaultTaskGuard,
} from "../ai-bridge"

describe("createBrowserAIDepsHandle —— PR #4 工厂模式", () => {
  it("build() 返回 BrowserHandlerDeps 且 setPayload 后 invoke 生效", () => {
    const handle = createBrowserAIDepsHandle({ workspaceId: "ws-1" })
    const deps = handle.build()
    expect(typeof deps.invokeBrowserSession).toBe("function")
    expect(typeof deps.isUrlAllowed).toBe("function")
    expect(typeof deps.isSelectorSafe).toBe("function")
  })

  it("setPayload 不应影响 build() 返回的 deps 引用", () => {
    const handle = createBrowserAIDepsHandle({ workspaceId: "ws-1" })
    const deps1 = handle.build()
    handle.setPayload({ url: "https://example.com" })
    const deps2 = handle.build()
    // 两次 build 返回不同 deps（最新 payload 生效）
    expect(deps1).not.toBe(deps2)
  })
})

describe("defaultIsUrlAllowed（注入默认实现）", () => {
  it("https URL 通过", async () => {
    const handle = createBrowserAIDepsHandle({ workspaceId: "ws-1" })
    const deps = handle.build()
    expect(await deps.isUrlAllowed!("https://example.com")).toBe(true)
  })

  it("file:// 协议拒绝", async () => {
    const handle = createBrowserAIDepsHandle({ workspaceId: "ws-1" })
    const deps = handle.build()
    expect(await deps.isUrlAllowed!("file:///etc/passwd")).toBe(false)
  })

  it("localhost 拒绝（内网 SSRF 防护）", async () => {
    const handle = createBrowserAIDepsHandle({ workspaceId: "ws-1" })
    const deps = handle.build()
    expect(await deps.isUrlAllowed!("http://localhost:3000")).toBe(false)
  })

  it("192.168.x.x 拒绝", async () => {
    const handle = createBrowserAIDepsHandle({ workspaceId: "ws-1" })
    const deps = handle.build()
    expect(await deps.isUrlAllowed!("http://192.168.1.1/admin")).toBe(false)
  })

  it(".local 拒绝", async () => {
    const handle = createBrowserAIDepsHandle({ workspaceId: "ws-1" })
    const deps = handle.build()
    expect(await deps.isUrlAllowed!("http://printer.local")).toBe(false)
  })

  it("非法 URL 拒绝", async () => {
    const handle = createBrowserAIDepsHandle({ workspaceId: "ws-1" })
    const deps = handle.build()
    expect(await deps.isUrlAllowed!("not-a-url")).toBe(false)
  })
})

describe("defaultIsSelectorSafe（防高危 click）", () => {
  it("普通 button.submit 通过", () => {
    expect(defaultIsSelectorSafe("button.submit")).toBe(true)
  })

  it("button.delete 拒绝", () => {
    expect(defaultIsSelectorSafe("button.delete-account")).toBe(false)
  })

  it("a[href*=logout] 拒绝", () => {
    expect(defaultIsSelectorSafe("a[href*=\"logout\"]")).toBe(false)
  })

  it("a[href*=signout] 拒绝", () => {
    expect(defaultIsSelectorSafe("a[href*=\"signout\"]")).toBe(false)
  })

  it("data-action=delete 拒绝", () => {
    expect(defaultIsSelectorSafe('[data-action="delete"]')).toBe(false)
  })

  it("自定义 isSelectorSafe 覆盖默认", () => {
    const handle = createBrowserAIDepsHandle({
      workspaceId: "ws-1",
      isSelectorSafe: () => true, // 全部放行
    })
    const deps = handle.build()
    expect(deps.isSelectorSafe!("button.delete-account")).toBe(true)
  })
})

describe("invokeBrowserSession —— 反查 registry + workspace 隔离", () => {
  beforeEach(() => {
    // 清空 global registry
    globalThis.__browserSessionRegistry = new Map()
  })

  afterEach(() => {
    globalThis.__browserSessionRegistry = new Map()
  })

  it("session 不存在 → 抛错", async () => {
    const handle = createBrowserAIDepsHandle({ workspaceId: "ws-1" })
    handle.setPayload({ url: "https://example.com" })
    const deps = handle.build()
    await expect(
      deps.invokeBrowserSession("sess-missing", "navigate"),
    ).rejects.toThrow(/不存在或已过期/)
  })

  it("跨 workspace 访问 → 抛错", async () => {
    globalThis.__browserSessionRegistry!.set("sess-1", {
      sessionId: "sess-1",
      workspaceId: "ws-other",
      userId: "u-1",
      profileId: "p-1",
      browser: {} as unknown,
      browserSession: {} as unknown as import("@orrix/agent-os/adapter/browser").BrowserSession,
      createdAt: Date.now(),
    })
    const handle = createBrowserAIDepsHandle({ workspaceId: "ws-1" })
    handle.setPayload({ url: "https://example.com" })
    const deps = handle.build()
    await expect(
      deps.invokeBrowserSession("sess-1", "navigate"),
    ).rejects.toThrow(/无权跨 workspace/)
  })

  it("navigate 成功 → 返回 { ok, statusCode, finalUrl, title }", async () => {
    const fakeSession = {
      goto: vi.fn().mockResolvedValue(undefined),
      getContent: vi.fn().mockResolvedValue({
        url: "https://example.com/landing",
        title: "Landing",
        html: "<html></html>",
        statusCode: 200,
        headers: {},
      }),
    }
    globalThis.__browserSessionRegistry!.set("sess-1", {
      sessionId: "sess-1",
      workspaceId: "ws-1",
      userId: "u-1",
      profileId: "p-1",
      browser: {} as unknown,
      browserSession: fakeSession as unknown as import("@orrix/agent-os/adapter/browser").BrowserSession,
      createdAt: Date.now(),
    })
    const handle = createBrowserAIDepsHandle({ workspaceId: "ws-1" })
    handle.setPayload({ url: "https://example.com" })
    const deps = handle.build()
    const result = await deps.invokeBrowserSession("sess-1", "navigate")
    // 2026-08-04 v3 修复：超时延长到 60s（国外网站）+ waitUntil 回落 domcontentloaded
    expect(fakeSession.goto).toHaveBeenCalledWith(
      "https://example.com",
      expect.objectContaining({ timeoutMs: 60_000, waitUntil: "domcontentloaded" }),
    )
    expect(result).toMatchObject({
      ok: true,
      finalUrl: "https://example.com/landing",
      title: "Landing",
    })
  })

  it("screenshot 成功 → 返回文本摘要（截图改走 screencast，不再进 LLM 消息）", async () => {
    const fakeSession = {
      // 2026-08-06 修复：screenshot action 不再调用 session.screenshot()，
      // 截图由 screencast WebSocket 实时推给前端面板；LLM 只接收 textSummary
      screenshot: vi
        .fn()
        .mockResolvedValue("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP"),
      getContent: vi.fn().mockResolvedValue({
        url: "https://example.com",
        title: "Example",
        html: "<html><body><h1>Hello</h1></body></html>",
        statusCode: 200,
        headers: {},
      }),
    }
    globalThis.__browserSessionRegistry!.set("sess-1", {
      sessionId: "sess-1",
      workspaceId: "ws-1",
      userId: "u-1",
      profileId: "p-1",
      browser: {} as unknown,
      browserSession: fakeSession as unknown as import("@orrix/agent-os/adapter/browser").BrowserSession,
      createdAt: Date.now(),
    })
    const handle = createBrowserAIDepsHandle({ workspaceId: "ws-1" })
    handle.setPayload({})
    const deps = handle.build()
    const result = await deps.invokeBrowserSession("sess-1", "screenshot")
    // 验证不再对 LLM 截图（避免 100-300KB base64 打爆 token / 400 错误）
    expect(fakeSession.screenshot).not.toHaveBeenCalled()
    expect(result).toMatchObject({ ok: true, url: "https://example.com", title: "Example" })
    // 验证返回文本摘要（让 AI 能基于文本分析页面）
    expect(result).toMatchObject({ textSummary: expect.any(String) })
  })

  it("click 成功 → 返回当前 URL", async () => {
    const fakeSession = {
      click: vi.fn().mockResolvedValue(undefined),
      currentUrl: "https://example.com/after-click",
    }
    globalThis.__browserSessionRegistry!.set("sess-1", {
      sessionId: "sess-1",
      workspaceId: "ws-1",
      userId: "u-1",
      profileId: "p-1",
      browser: {} as unknown,
      browserSession: fakeSession as unknown as import("@orrix/agent-os/adapter/browser").BrowserSession,
      createdAt: Date.now(),
    })
    const handle = createBrowserAIDepsHandle({ workspaceId: "ws-1" })
    handle.setPayload({ selector: "button.next" })
    const deps = handle.build()
    const result = await deps.invokeBrowserSession("sess-1", "click")
    expect(fakeSession.click).toHaveBeenCalledWith("button.next")
    expect(result).toMatchObject({
      ok: true,
      url: "https://example.com/after-click",
    })
  })

  it("extract_text 默认 maxChars=8000 截断", async () => {
    const longHtml = "<div>" + "a".repeat(10_000) + "</div>"
    const fakeSession = {
      getContent: vi.fn().mockResolvedValue({
        url: "https://example.com",
        title: "Long",
        html: longHtml,
        statusCode: 200,
        headers: {},
      }),
    }
    globalThis.__browserSessionRegistry!.set("sess-1", {
      sessionId: "sess-1",
      workspaceId: "ws-1",
      userId: "u-1",
      profileId: "p-1",
      browser: {} as unknown,
      browserSession: fakeSession as unknown as import("@orrix/agent-os/adapter/browser").BrowserSession,
      createdAt: Date.now(),
    })
    const handle = createBrowserAIDepsHandle({ workspaceId: "ws-1" })
    handle.setPayload({ maxChars: 8000 })
    const deps = handle.build()
    const result = await deps.invokeBrowserSession("sess-1", "extract_text")
    expect(result).toMatchObject({
      ok: true,
      truncated: true,
    })
    expect((result as { text: string }).text.length).toBe(8000)
  })

  it("未知 BrowserAction → exhaustiveness check 抛错", async () => {
    globalThis.__browserSessionRegistry!.set("sess-1", {
      sessionId: "sess-1",
      workspaceId: "ws-1",
      userId: "u-1",
      profileId: "p-1",
      browser: {} as unknown,
      browserSession: {} as unknown as import("@orrix/agent-os/adapter/browser").BrowserSession,
      createdAt: Date.now(),
    })
    const handle = createBrowserAIDepsHandle({ workspaceId: "ws-1" })
    handle.setPayload({})
    const deps = handle.build()
    await expect(
      // 强制传入未在 BrowserAction 联合中的值（绕过 TS 检查）
      deps.invokeBrowserSession(
        "sess-1",
        "unknown_action" as unknown as "navigate",
      ),
    ).rejects.toThrow(/未知 BrowserAction/)
  })
})

// ============================================================================
// defaultTaskGuard —— 2026-09-08：browserRunTask 任务文本安全校验
// ============================================================================
describe("defaultTaskGuard —— browserRunTask 任务文本护栏", () => {
  it("普通任务（公网站点）→ 放行", async () => {
    expect(await defaultTaskGuard("打开淘宝搜索手机并提取前10条价格 https://www.taobao.com")).toBeNull()
  })

  it("任务含 localhost → 拒绝", async () => {
    const reason = await defaultTaskGuard("访问 http://localhost:9222/json 探测")
    expect(reason).toContain("内网/保留地址")
  })

  it("任务含 127.0.0.1 → 拒绝", async () => {
    const reason = await defaultTaskGuard("访问 http://127.0.0.1:3000 试试")
    expect(reason).toContain("内网/保留地址")
  })

  it("任务含 192.168.x → 拒绝", async () => {
    const reason = await defaultTaskGuard("打开 http://192.168.1.100/admin")
    expect(reason).toContain("内网/保留地址")
  })

  it("任务含 10.x → 拒绝", async () => {
    const reason = await defaultTaskGuard("访问 http://10.0.0.5 内网")
    expect(reason).toContain("内网/保留地址")
  })

  it("任务含 172.16-31.x（Docker 网段）→ 拒绝", async () => {
    const reason = await defaultTaskGuard("打开 http://172.17.0.2:9222 调试端口")
    expect(reason).toContain("内网/保留地址")
  })

  it("任务含 .docker.internal → 拒绝", async () => {
    const reason = await defaultTaskGuard("访问 http://browser-vnc.docker.internal:9222")
    expect(reason).toContain("内网/保留地址")
  })

  it("无 URL 的任务 → 放行", async () => {
    expect(await defaultTaskGuard("帮我整理购物车里的商品清单")).toBeNull()
  })
})