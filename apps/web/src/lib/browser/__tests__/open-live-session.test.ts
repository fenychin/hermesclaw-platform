/**
 * openLiveSession service 单测
 *
 * Phase 3 复盘修复：service 层去重 + 单测覆盖
 * Phase 5.5 修复：profiles 为空时返 NO_PROFILE 错误码（不再 fallback "default" 导致 404）
 *
 * 覆盖：
 * 1. 成功路径：返回完整字段
 * 2. profiles 为空 → 返 NO_PROFILE 错误码（**不调** session API）
 * 3. profiles 存在但都 disabled/rotated → 返 NO_PROFILE
 * 4. 未登录（401） → 返 UNAUTHORIZED 错误码
 * 5. 后端缺 liveViewerUrl → 视为失败（code: SERVER）
 * 6. session 创建网络异常 → 返 NETWORK 错误码
 * 7. 不传 taskId：add-menu-popover 路径
 */

import { describe, it, expect, vi } from "vitest"
import { openLiveSession, getOpenLiveSessionErrorHint } from "../open-live-session"

function makeFetchMock(handler: (url: string, init?: RequestInit) => Promise<Response>): typeof globalThis.fetch {
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const urlStr = typeof url === "string" ? url : url.toString()
    return handler(urlStr, init)
  }) as unknown as typeof globalThis.fetch
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

describe("openLiveSession —— service 层", () => {
  it("成功路径：返回完整字段", async () => {
    const fetchMock = makeFetchMock(async (url) => {
      if (url.endsWith("/api/browser/profiles")) {
        return jsonResponse(200, {
          success: true,
          data: {
            profiles: [
              { profileId: "prof-1", status: "active" },
              { profileId: "prof-2", status: "disabled" },
            ],
          },
        })
      }
      if (url.includes("/api/browser/profiles/prof-1/session")) {
        return jsonResponse(200, {
          success: true,
          data: {
            sessionId: "sess-abc",
            profileId: "prof-1",
            liveViewerUrl: "/api/browser/proxy/preview?sessionId=sess-abc",
            viewerWsUrl: "ws://127.0.0.1:49337/json/version",
            cdpEndpoint: "http://127.0.0.1:49337/json/version",
            cookiesInjected: true,
            expiresAt: "2026-07-22T00:00:00Z",
          },
        })
      }
      throw new Error(`Unexpected URL: ${url}`)
    })

    const result = await openLiveSession({
      fetchImpl: fetchMock,
      taskId: "task-1",
      workflowRunId: "run-1",
    })

    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error("unreachable")
    expect(result.sessionId).toBe("sess-abc")
    expect(result.profileId).toBe("prof-1")
    expect(result.liveViewerUrl).toContain("/api/browser/proxy/preview")
    expect(result.cookiesInjected).toBe(true)
    expect(result.cdpEndpoint).toBe("http://127.0.0.1:49337/json/version")
    expect(result.expiresAt).toBe("2026-07-22T00:00:00Z")
  })

  // ===== Phase 5.5 修复后的行为 =====

  it("Phase 5.5: profiles 列表为空 → 返 NO_PROFILE，**不调** session API", async () => {
    let sessionApiCalled = false
    const fetchMock = makeFetchMock(async (url) => {
      if (url.endsWith("/api/browser/profiles")) {
        return jsonResponse(200, { success: true, data: { profiles: [] } })
      }
      if (url.includes("/api/browser/profiles/") && url.includes("/session")) {
        sessionApiCalled = true
        return jsonResponse(200, { success: true, data: {} })
      }
      throw new Error(`Unexpected URL: ${url}`)
    })

    const result = await openLiveSession({ fetchImpl: fetchMock })
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error("unreachable")
    expect(result.code).toBe("NO_PROFILE")
    expect(result.error).toContain("BrowserProfile")
    expect(sessionApiCalled).toBe(false) // 关键：不再走 fallback "default"
  })

  it("Phase 5.5: profiles 存在但都 disabled → 返 NO_PROFILE", async () => {
    let sessionApiCalled = false
    const fetchMock = makeFetchMock(async (url) => {
      if (url.endsWith("/api/browser/profiles")) {
        return jsonResponse(200, {
          success: true,
          data: {
            profiles: [
              { profileId: "prof-1", status: "disabled" },
              { profileId: "prof-2", status: "rotated" },
            ],
          },
        })
      }
      if (url.includes("/session")) {
        sessionApiCalled = true
        return jsonResponse(200, { success: true, data: {} })
      }
      throw new Error(`Unexpected URL: ${url}`)
    })

    const result = await openLiveSession({ fetchImpl: fetchMock })
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error("unreachable")
    expect(result.code).toBe("NO_PROFILE")
    expect(sessionApiCalled).toBe(false)
  })

  it("Phase 5.5: profiles 列表 401 → 返 UNAUTHORIZED", async () => {
    let sessionApiCalled = false
    const fetchMock = makeFetchMock(async (url) => {
      if (url.endsWith("/api/browser/profiles")) {
        return jsonResponse(401, { success: false, error: "未登录" })
      }
      if (url.includes("/session")) {
        sessionApiCalled = true
        return jsonResponse(200, { success: true, data: {} })
      }
      throw new Error(`Unexpected URL: ${url}`)
    })

    const result = await openLiveSession({ fetchImpl: fetchMock })
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error("unreachable")
    expect(result.code).toBe("UNAUTHORIZED")
    expect(result.error).toContain("未登录")
    expect(sessionApiCalled).toBe(false)
  })

  it("profile 列表接口异常（网络断开） → 静默返 NETWORK", async () => {
    const fetchMock = makeFetchMock(async (url) => {
      if (url.endsWith("/api/browser/profiles")) {
        throw new Error("network down")
      }
      throw new Error(`Unexpected URL: ${url}`)
    })

    const result = await openLiveSession({ fetchImpl: fetchMock })
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error("unreachable")
    expect(result.code).toBe("NETWORK")
    expect(result.error).toContain("网络")
  })

  it("后端缺 liveViewerUrl → 视为失败（code: SERVER）", async () => {
    const fetchMock = makeFetchMock(async (url) => {
      if (url.endsWith("/api/browser/profiles")) {
        return jsonResponse(200, { success: true, data: { profiles: [{ profileId: "prof-x", status: "active" }] } })
      }
      if (url.includes("/api/browser/profiles/prof-x/session")) {
        return jsonResponse(200, {
          success: true,
          data: { sessionId: "sess-y" }, // ← 没有 liveViewerUrl
        })
      }
      throw new Error(`Unexpected URL: ${url}`)
    })

    const result = await openLiveSession({ fetchImpl: fetchMock })
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error("unreachable")
    expect(result.code).toBe("SERVER")
    expect(result.error).toContain("服务器")
  })

  it("session 创建 401 → 返 UNAUTHORIZED", async () => {
    const fetchMock = makeFetchMock(async (url) => {
      if (url.endsWith("/api/browser/profiles")) {
        return jsonResponse(200, { success: true, data: { profiles: [{ profileId: "prof-x", status: "active" }] } })
      }
      if (url.includes("/api/browser/profiles/prof-x/session")) {
        return jsonResponse(401, { success: false, error: "未登录" })
      }
      throw new Error(`Unexpected URL: ${url}`)
    })

    const result = await openLiveSession({ fetchImpl: fetchMock })
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error("unreachable")
    expect(result.code).toBe("UNAUTHORIZED")
  })

  it("session 创建网络异常 → ok:false 含错误信息 + code NETWORK", async () => {
    const fetchMock = makeFetchMock(async (url) => {
      if (url.endsWith("/api/browser/profiles")) {
        return jsonResponse(200, { success: true, data: { profiles: [{ profileId: "prof-x", status: "active" }] } })
      }
      throw new Error("session POST failed")
    })

    const result = await openLiveSession({ fetchImpl: fetchMock })
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error("unreachable")
    // Phase 5.5：service 层对网络错返回友好提示，不再透传原始 Error.message
    expect(result.code).toBe("NETWORK")
    expect(result.error).toContain("网络")
  })

  it("add-menu-popover 路径：不传 taskId → body 不含 taskId", async () => {
    const fetchMock = makeFetchMock(async (url) => {
      if (url.endsWith("/api/browser/profiles")) {
        return jsonResponse(200, {
          success: true,
          data: { profiles: [{ profileId: "prof-menu", status: "active" }] },
        })
      }
      if (url.includes("/api/browser/profiles/prof-menu/session")) {
        return jsonResponse(200, {
          success: true,
          data: {
            sessionId: "sess-menu",
            profileId: "prof-menu",
            liveViewerUrl: "/api/browser/proxy/preview?sessionId=sess-menu",
            cookiesInjected: false,
          },
        })
      }
      throw new Error(`Unexpected URL: ${url}`)
    })

    const result = await openLiveSession({ fetchImpl: fetchMock })
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error("unreachable")
    expect(result.cookiesInjected).toBe(false)
    // 不传 taskId → body 不应包含 taskId（验证 service 层语义干净）
    const calls = (fetchMock as unknown as { mock: { calls: Array<[string, RequestInit?]> } }).mock.calls
    const sessionCall = calls.find(([u]) => u.includes("/session"))
    expect(sessionCall).toBeDefined()
    const body = JSON.parse(sessionCall?.[1]?.body as string ?? "{}")
    expect(body).not.toHaveProperty("taskId")
    expect(body).not.toHaveProperty("workflowRunId")
    expect(body.ttlMs).toBe(30 * 60 * 1000)
  })
})

describe("getOpenLiveSessionErrorHint —— Phase 5.5 错误码提示", () => {
  it("NO_PROFILE → 引导去『浏览器画像』", () => {
    expect(getOpenLiveSessionErrorHint("NO_PROFILE")).toContain("浏览器画像")
  })
  it("UNAUTHORIZED → 引导重新登录", () => {
    expect(getOpenLiveSessionErrorHint("UNAUTHORIZED")).toContain("登录")
  })
  it("NOT_FOUND → 引导刷新页面", () => {
    expect(getOpenLiveSessionErrorHint("NOT_FOUND")).toContain("刷新")
  })
  it("SERVER → 引导稍后重试", () => {
    expect(getOpenLiveSessionErrorHint("SERVER")).toContain("重试")
  })
  it("NETWORK → 引导检查网络", () => {
    expect(getOpenLiveSessionErrorHint("NETWORK")).toContain("网络")
  })
})