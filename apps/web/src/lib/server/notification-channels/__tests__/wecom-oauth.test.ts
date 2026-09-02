/**
 * 企业微信 OAuth 帮助模块单元测试（v3.00.21.03-beta）
 *
 * 验证：
 * - 未配置环境变量 → getWecomOAuthConfig() null / isWecomOAuthConfigured() false
 * - buildWecomAuthorizeUrl 正确构造 qrConnect 扫码链接（appid=CorpId&agentid&redirect_uri&state）
 * - getWecomAccessToken：CorpId+Secret 换全局 access_token + 进程内缓存（同窗口不重复请求）
 * - getWecomUserByCode：企业成员返回 userid；openid-only 抛错提示未加入通讯录
 * - sendWecomAppMessage：构造 message/send 请求体（touser=userid&agentid&text）
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

import {
  getWecomOAuthConfig,
  isWecomOAuthConfigured,
  buildWecomAuthorizeUrl,
  getWecomAccessToken,
  getWecomUserByCode,
  sendWecomAppMessage,
  sendWecomAppMarkdown,
} from "../wecom-oauth"

const CORP_ID = "N4aD1L7zQmJwacpP"
const AGENT_ID = "1000002"
const SECRET = "q89NL-HoTn_sVRs5sx87QOHL0tbyC5eypkkkl4a6FPc"

// 按 URL 路径分发的 fetch mock：gettoken → 固定 token；其余按测试注册的行为响应。
function installFetchRouter(
  routes: Record<string, () => Promise<Record<string, unknown>>>,
): ReturnType<typeof vi.fn> {
  const fn = vi.fn((input: string) => {
    const url = String(input)
    for (const [path, handler] of Object.entries(routes)) {
      if (url.includes(path)) return handler().then((body) => ({ ok: true, json: async () => body }))
    }
    throw new Error(`未注册的 fetch URL: ${url}`)
  })
  ;(globalThis as any).fetch = fn
  return fn
}

function okWecom(errcode = 0, extra: Record<string, unknown> = {}) {
  return { errcode, errmsg: "ok", ...extra }
}

function stubEnv(on: boolean) {
  if (on) {
    vi.stubEnv("WECOM_CORP_ID", CORP_ID)
    vi.stubEnv("WECOM_AGENT_ID", AGENT_ID)
    vi.stubEnv("WECOM_SECRET", SECRET)
  } else {
    vi.stubEnv("WECOM_CORP_ID", "")
    vi.stubEnv("WECOM_AGENT_ID", "")
    vi.stubEnv("WECOM_SECRET", "")
  }
}

beforeEach(() => {
  delete (globalThis as any).__wecomTokenCache
})
afterEach(() => {
  vi.unstubAllEnvs()
  delete (globalThis as any).__wecomTokenCache
  delete (globalThis as any).fetch
})

describe("企业微信 OAuth 配置读取", () => {
  it("未配置环境变量 → getWecomOAuthConfig() null，isWecomOAuthConfigured() false", () => {
    stubEnv(false)
    expect(getWecomOAuthConfig()).toBeNull()
    expect(isWecomOAuthConfigured()).toBe(false)
  })

  it("三项齐备 → 返回配置，isWecomOAuthConfigured() true", () => {
    stubEnv(true)
    const cfg = getWecomOAuthConfig()
    expect(cfg).not.toBeNull()
    expect(cfg?.corpId).toBe(CORP_ID)
    expect(cfg?.agentId).toBe(AGENT_ID)
    expect(cfg?.secret).toBe(SECRET)
    expect(isWecomOAuthConfigured()).toBe(true)
  })

  it("缺 Secret → null（三项缺一不可）", () => {
    vi.stubEnv("WECOM_CORP_ID", CORP_ID)
    vi.stubEnv("WECOM_AGENT_ID", AGENT_ID)
    vi.stubEnv("WECOM_SECRET", "")
    expect(getWecomOAuthConfig()).toBeNull()
  })
})

describe("buildWecomAuthorizeUrl", () => {
  it("正确构造 qrConnect 扫码链接（appid=CorpId、agentid、redirect_uri、state）", () => {
    stubEnv(true)
    const url = buildWecomAuthorizeUrl({
      redirectUri: "https://os.acadai.cn/api/notification-channels/wecom/callback",
      state: "nc_abc123",
    })
    expect(url).toContain("https://open.work.weixin.qq.com/wwopen/sso/qrConnect")
    expect(url).toContain(`appid=${CORP_ID}`)
    expect(url).toContain(`agentid=${AGENT_ID}`)
    expect(url).toContain("redirect_uri=https%3A%2F%2Fos.acadai.cn%2Fapi%2Fnotification-channels%2Fwecom%2Fcallback")
    expect(url).toContain("state=nc_abc123")
  })

  it("未配置 → 抛错", () => {
    stubEnv(false)
    expect(() =>
      buildWecomAuthorizeUrl({
        redirectUri: "https://os.acadai.cn/callback",
        state: "s",
      }),
    ).toThrow(/WECOM_CORP_ID/)
  })
})

describe("getWecomAccessToken", () => {
  it("用 CorpId+Secret 换全局 access_token", async () => {
    stubEnv(true)
    const fetchMock = installFetchRouter({
      "/cgi-bin/gettoken": async () => okWecom(0, { access_token: "TOKEN_1", expires_in: 7200 }),
    })
    const token = await getWecomAccessToken()
    expect(token).toBe("TOKEN_1")
    const [url] = fetchMock.mock.calls[0]
    expect(String(url)).toContain("/cgi-bin/gettoken")
    expect(String(url)).toContain(`corpid=${CORP_ID}`)
    expect(String(url)).toContain(`corpsecret=${SECRET}`)
  })

  it("缓存生效：同窗口第二次调用不重复请求 gettoken", async () => {
    stubEnv(true)
    const fetchMock = installFetchRouter({
      "/cgi-bin/gettoken": async () => okWecom(0, { access_token: "TOKEN_CACHE", expires_in: 7200 }),
    })
    await getWecomAccessToken()
    await getWecomAccessToken()
    expect(fetchMock.mock.calls.length).toBe(1)
  })

  it("errcode≠0 → 抛错", async () => {
    stubEnv(true)
    installFetchRouter({
      "/cgi-bin/gettoken": async () => okWecom(40013, { errmsg: "invalid corpid" }),
    })
    await expect(getWecomAccessToken()).rejects.toThrow(/40013/)
  })
})

describe("getWecomUserByCode", () => {
  it("企业成员 → 返回 userid（并补全姓名）", async () => {
    stubEnv(true)
    const fetchMock = installFetchRouter({
      "/cgi-bin/gettoken": async () => okWecom(0, { access_token: "T", expires_in: 7200 }),
      "/cgi-bin/auth/getuserinfo": async () => okWecom(0, { userid: "zhangsan", openid: "" }),
      "/cgi-bin/user/get": async () => okWecom(0, { name: "张三", avatar: "https://avatar" }),
    })
    const info = await getWecomUserByCode("authcode_1")
    expect(info.userId).toBe("zhangsan")
    expect(info.name).toBe("张三")
    expect(info.avatarUrl).toBe("https://avatar")
    // 调用链：gettoken / getuserinfo / user/get 各一次
    const urls = fetchMock.mock.calls.map((c) => String(c[0]))
    expect(urls.filter((u) => u.includes("gettoken")).length).toBe(1)
    expect(urls.filter((u) => u.includes("getuserinfo")).length).toBe(1)
    expect(urls.filter((u) => u.includes("/user/get")).length).toBe(1)
  })

  it("openid-only（未加入企业）→ 抛错提示加入通讯录", async () => {
    stubEnv(true)
    installFetchRouter({
      "/cgi-bin/gettoken": async () => okWecom(0, { access_token: "T", expires_in: 7200 }),
      "/cgi-bin/auth/getuserinfo": async () => okWecom(0, { openid: "o_xxx" }),
    })
    await expect(getWecomUserByCode("authcode_openid")).rejects.toThrow(/加入本企业通讯录/)
  })

  it("getuserinfo errcode≠0 → 抛错", async () => {
    stubEnv(true)
    installFetchRouter({
      "/cgi-bin/gettoken": async () => okWecom(0, { access_token: "T", expires_in: 7200 }),
      "/cgi-bin/auth/getuserinfo": async () => okWecom(40014, { errmsg: "invalid code" }),
    })
    await expect(getWecomUserByCode("badcode")).rejects.toThrow(/40014/)
  })
})

describe("sendWecomAppMessage", () => {
  it("构造 message/send 请求体（touser=userid、agentid、text）", async () => {
    stubEnv(true)
    const fetchMock = installFetchRouter({
      "/cgi-bin/gettoken": async () => okWecom(0, { access_token: "T", expires_in: 7200 }),
      "/cgi-bin/message/send": async () => okWecom(0),
    })
    await sendWecomAppMessage({ userId: "zhangsan", text: "[ORRIX 报警] 任务完成" })

    const sendCall = fetchMock.mock.calls.find((c) => String(c[0]).includes("message/send"))
    expect(sendCall).toBeDefined()
    const [url, init] = sendCall as unknown as [string, RequestInit]
    expect(String(url)).toContain("access_token=T")
    expect(init.method).toBe("POST")
    const body = JSON.parse(String(init.body))
    expect(body.touser).toBe("zhangsan")
    expect(body.msgtype).toBe("text")
    expect(body.agentid).toBe(1000002) // 字符串 AgentId 转数字
    expect(body.text.content).toContain("任务完成")
    expect(body.safe).toBe(0)
  })

  it("发送 errcode≠0 → 抛错", async () => {
    stubEnv(true)
    installFetchRouter({
      "/cgi-bin/gettoken": async () => okWecom(0, { access_token: "T", expires_in: 7200 }),
      "/cgi-bin/message/send": async () => okWecom(60111, { errmsg: "userid not in visible range" }),
    })
    await expect(
      sendWecomAppMessage({ userId: "zhangsan", text: "t" }),
    ).rejects.toThrow(/60111/)
  })
})
