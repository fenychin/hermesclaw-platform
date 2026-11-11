/**
 * 出站代理调度单元测试
 *
 * 覆盖（2026-10-14 根因修复回归）：
 * - shouldUseOutboundProxy：OUTBOUND_PROXY 缺失时恒 false；命中
 *   telegram/discord 主机后缀为 true；境内 API 与非法 URL 为 false
 * - fetchExternal：未命中走全局 fetch；命中时经 undici ProxyAgent 转发
 *   （mock undici 模块，断言 dispatcher 注入）
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { fetchExternal, shouldUseOutboundProxy } from "../outbound-proxy"

const fetchMock = vi.fn()

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.resetModules()
  fetchMock.mockReset()
})

describe("shouldUseOutboundProxy", () => {
  it("OUTBOUND_PROXY 未配置时恒为 false（含被墙主机）", () => {
    delete process.env.OUTBOUND_PROXY
    expect(shouldUseOutboundProxy("https://api.telegram.org/bot1/getMe")).toBe(false)
  })

  it("命中 api.telegram.org 为 true", () => {
    process.env.OUTBOUND_PROXY = "http://10.255.7.1:10809"
    expect(shouldUseOutboundProxy("https://api.telegram.org/bot1/getMe")).toBe(true)
  })

  it("discord.com 及子域命中", () => {
    process.env.OUTBOUND_PROXY = "http://10.255.7.1:10809"
    expect(shouldUseOutboundProxy("https://discord.com/api/v10/channels/1/messages")).toBe(
      true
    )
  })

  it("境内 API（飞书/企微）不命中，保持直连", () => {
    process.env.OUTBOUND_PROXY = "http://10.255.7.1:10809"
    expect(shouldUseOutboundProxy("https://open.feishu.cn/open-apis/im/v1/messages")).toBe(
      false
    )
    expect(
      shouldUseOutboundProxy("https://qyapi.weixin.qq.com/cgi-bin/gettoken")
    ).toBe(false)
  })

  it("伪装后缀（evil-api.telegram.org 攻击域）不命中", () => {
    process.env.OUTBOUND_PROXY = "http://10.255.7.1:10809"
    expect(shouldUseOutboundProxy("https://evil-api.telegram.org/x")).toBe(false)
  })

  it("非法 URL 返回 false", () => {
    process.env.OUTBOUND_PROXY = "http://10.255.7.1:10809"
    expect(shouldUseOutboundProxy("not-a-url")).toBe(false)
  })
})

describe("fetchExternal", () => {
  it("未命中代理时走全局 fetch 直连", async () => {
    delete process.env.OUTBOUND_PROXY
    fetchMock.mockResolvedValue(new Response("{}", { status: 200 }))
    await fetchExternal("https://open.feishu.cn/x", { method: "POST" })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("命中代理时经 undici ProxyAgent 转发且不消耗全局 fetch", async () => {
    process.env.OUTBOUND_PROXY = "http://10.255.7.1:10809"
    const undiciFetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }))
    class FakeProxyAgent {
      uri: string
      constructor(opts: { uri: string }) {
        this.uri = opts.uri
      }
    }
    vi.doMock("undici", () => ({ ProxyAgent: FakeProxyAgent, fetch: undiciFetchMock }))
    vi.resetModules()
    const { fetchExternal: fresh } = await import("../outbound-proxy")

    await fresh("https://api.telegram.org/bot1/setWebhook", { method: "POST" })

    expect(undiciFetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).not.toHaveBeenCalled()
    const [url, init] = undiciFetchMock.mock.calls[0] as [
      string,
      { dispatcher?: FakeProxyAgent },
    ]
    expect(url).toBe("https://api.telegram.org/bot1/setWebhook")
    expect(init.dispatcher).toBeInstanceOf(FakeProxyAgent)
    expect(init.dispatcher?.uri).toBe("http://10.255.7.1:10809")
  })
})
