/**
 * 飞书 OAuth 帮助模块单元测试
 *
 * 验证：
 * - 配置读取：未配置返回 null；App ID + App Secret 齐备返回配置
 * - buildFeishuAuthorizeUrl 构造授权链接（client_id/redirect_uri/state）
 * - getTenantAccessToken 用应用身份（app_id+app_secret）换取 tenant_access_token
 * - sendFeishuBotMessage：IM v1 文本消息请求体（msg_type=text，content 为 JSON 字符串）
 * - sendFeishuBotCard：IM v1 互动卡片请求体（msg_type=interactive，content 为卡片 JSON 字符串）
 * - 业务 code≠0 → 抛错
 */
import { describe, it, expect, vi, afterEach } from "vitest"

import {
  getFeishuOAuthConfig,
  isFeishuOAuthConfigured,
  buildFeishuAuthorizeUrl,
  getTenantAccessToken,
  sendFeishuBotMessage,
  sendFeishuBotCard,
} from "../feishu-oauth"

const APP_ID = "cli_a1b2c3"
const APP_SECRET = "test_secret"

// 按 URL 路径分发的 fetch mock（与 wecom-oauth.test.ts 同款约定）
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

function stubEnv(on: boolean) {
  if (on) {
    vi.stubEnv("FEISHU_APP_ID", APP_ID)
    vi.stubEnv("FEISHU_APP_SECRET", APP_SECRET)
  } else {
    vi.stubEnv("FEISHU_APP_ID", "")
    vi.stubEnv("FEISHU_APP_SECRET", "")
  }
}

afterEach(() => {
  vi.unstubAllEnvs()
  delete (globalThis as any).fetch
})

describe("飞书 OAuth 配置读取", () => {
  it("未配置环境变量 → getFeishuOAuthConfig() null，isFeishuOAuthConfigured() false", () => {
    stubEnv(false)
    expect(getFeishuOAuthConfig()).toBeNull()
    expect(isFeishuOAuthConfigured()).toBe(false)
  })

  it("App ID + Secret 齐备 → 返回配置", () => {
    stubEnv(true)
    const cfg = getFeishuOAuthConfig()
    expect(cfg).not.toBeNull()
    expect(cfg?.appId).toBe(APP_ID)
    expect(cfg?.appSecret).toBe(APP_SECRET)
    expect(isFeishuOAuthConfigured()).toBe(true)
  })
})

describe("buildFeishuAuthorizeUrl", () => {
  it("构造授权链接（client_id、redirect_uri、state）", () => {
    stubEnv(true)
    const url = buildFeishuAuthorizeUrl({
      redirectUri: "https://os.example.com/api/notification-channels/feishu/callback",
      state: "fs_abc",
    })
    expect(url).toContain("https://accounts.feishu.cn/open-apis/authen/v1/authorize")
    expect(url).toContain(`client_id=${APP_ID}`)
    expect(url).toContain("redirect_uri=https%3A%2F%2Fos.example.com%2Fapi%2Fnotification-channels%2Ffeishu%2Fcallback")
    expect(url).toContain("state=fs_abc")
  })

  it("未配置 → 抛错", () => {
    stubEnv(false)
    expect(() =>
      buildFeishuAuthorizeUrl({ redirectUri: "https://x/cb", state: "s" }),
    ).toThrow(/FEISHU_APP_ID/)
  })
})

describe("getTenantAccessToken", () => {
  it("用 app_id+app_secret 换 tenant_access_token", async () => {
    stubEnv(true)
    const fetchMock = installFetchRouter({
      "tenant_access_token/internal": async () => ({ code: 0, tenant_access_token: "TNT_1" }),
    })
    const token = await getTenantAccessToken()
    expect(token).toBe("TNT_1")
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(String(url)).toContain("tenant_access_token/internal")
    const body = JSON.parse(String(init.body))
    expect(body.app_id).toBe(APP_ID)
    expect(body.app_secret).toBe(APP_SECRET)
  })

  it("code≠0 → 抛错", async () => {
    stubEnv(true)
    installFetchRouter({
      "tenant_access_token/internal": async () => ({ code: 10003, msg: "invalid app_id" }),
    })
    await expect(getTenantAccessToken()).rejects.toThrow(/10003/)
  })
})

describe("sendFeishuBotMessage / sendFeishuBotCard", () => {
  it("sendFeishuBotMessage：IM v1 请求体（msg_type=text，content 为 JSON 字符串）", async () => {
    stubEnv(true)
    const fetchMock = installFetchRouter({
      "tenant_access_token/internal": async () => ({ code: 0, tenant_access_token: "TNT" }),
      "im/v1/messages": async () => ({ code: 0 }),
    })
    await sendFeishuBotMessage({ openId: "ou_123", text: "任务完成" })

    const sendCall = fetchMock.mock.calls.find((c) => String(c[0]).includes("im/v1/messages"))
    expect(sendCall).toBeDefined()
    const [url, init] = sendCall as unknown as [string, RequestInit]
    expect(String(url)).toContain("receive_id_type=open_id")
    expect(init.method).toBe("POST")
    const body = JSON.parse(String(init.body))
    expect(body.receive_id).toBe("ou_123")
    expect(body.msg_type).toBe("text")
    expect(JSON.parse(body.content)).toEqual({ text: "任务完成" })
  })

  it("sendFeishuBotCard：IM v1 请求体（msg_type=interactive，content 为卡片 JSON 字符串）", async () => {
    stubEnv(true)
    const fetchMock = installFetchRouter({
      "tenant_access_token/internal": async () => ({ code: 0, tenant_access_token: "TNT" }),
      "im/v1/messages": async () => ({ code: 0 }),
    })
    const card = {
      config: { wide_screen_mode: true },
      header: { template: "green", title: { tag: "plain_text", content: "✅ 任务完成｜日报" } },
      elements: [{ tag: "div", text: { tag: "lark_md", content: "📌 摘要" } }],
    }
    await sendFeishuBotCard({ openId: "ou_456", card })

    const sendCall = fetchMock.mock.calls.find((c) => String(c[0]).includes("im/v1/messages"))
    expect(sendCall).toBeDefined()
    const [url, init] = sendCall as unknown as [string, RequestInit]
    expect(String(url)).toContain("receive_id_type=open_id")
    const body = JSON.parse(String(init.body))
    expect(body.receive_id).toBe("ou_456")
    expect(body.msg_type).toBe("interactive")
    expect(JSON.parse(body.content)).toEqual(card)
  })

  it("发送 code≠0 → 抛错（提示发卡片失败）", async () => {
    stubEnv(true)
    installFetchRouter({
      "tenant_access_token/internal": async () => ({ code: 0, tenant_access_token: "TNT" }),
      "im/v1/messages": async () => ({ code: 99991672, msg: "no permission" }),
    })
    await expect(
      sendFeishuBotCard({ openId: "ou_789", card: { elements: [] } }),
    ).rejects.toThrow(/发卡片失败/)
  })
})
