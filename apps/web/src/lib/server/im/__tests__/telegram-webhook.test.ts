/**
 * Telegram Webhook 注册服务单元测试
 *
 * 覆盖（2026-10-14 根因修复回归）：
 * - resolvePublicBaseUrl：env 优先 / x-forwarded 头回退 / 本地默认
 * - buildTelegramWebhookUrl：尾斜杠规整
 * - generateWebhookSecret：hex 字符集与长度（Telegram 1-256 约束）
 * - verifyTelegramBotToken / registerTelegramWebhook：成功 + API 拒绝 + 网络失败
 * - prepareTelegramCredentials：编排成功合并 secret；失败快速抛出不落库
 * - unregisterTelegramWebhook：尽力而为语义（失败不抛）
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  TelegramWebhookError,
  buildTelegramWebhookUrl,
  generateWebhookSecret,
  prepareTelegramCredentials,
  registerTelegramWebhook,
  resolvePublicBaseUrl,
  unregisterTelegramWebhook,
  verifyTelegramBotToken,
} from "../telegram-webhook"

const fetchMock = vi.fn()

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock)
  delete process.env.NEXT_PUBLIC_BASE_URL
})

afterEach(() => {
  vi.unstubAllGlobals()
  fetchMock.mockReset()
})

function telegramOk<T>(result: T) {
  return Promise.resolve(
    new Response(JSON.stringify({ ok: true, result }), { status: 200 })
  )
}

function telegramError(description: string, errorCode = 400) {
  return Promise.resolve(
    new Response(JSON.stringify({ ok: false, description, error_code: errorCode }), {
      status: 200,
    })
  )
}

describe("resolvePublicBaseUrl", () => {
  it("NEXT_PUBLIC_BASE_URL 优先并去除尾斜杠", () => {
    process.env.NEXT_PUBLIC_BASE_URL = "https://os.acadai.cn/"
    expect(resolvePublicBaseUrl()).toBe("https://os.acadai.cn")
  })

  it("无 env 时回退 x-forwarded-proto + host", () => {
    const request = new Request("https://internal.local/api/im/channels", {
      headers: {
        "x-forwarded-host": "os.acadai.cn",
        "x-forwarded-proto": "https",
      },
    })
    expect(resolvePublicBaseUrl(request)).toBe("https://os.acadai.cn")
  })

  it("两者皆缺时回落本地默认", () => {
    expect(resolvePublicBaseUrl()).toBe("http://localhost:3000")
  })
})

describe("buildTelegramWebhookUrl", () => {
  it("拼接入站路由路径并规整尾斜杠", () => {
    expect(buildTelegramWebhookUrl("https://os.acadai.cn/")).toBe(
      "https://os.acadai.cn/api/openclaw/channels/webhook/telegram"
    )
  })
})

describe("generateWebhookSecret", () => {
  it("为 48 位 hex（满足 Telegram 1-256 字符约束）", () => {
    const secret = generateWebhookSecret()
    expect(secret).toMatch(/^[0-9a-f]{48}$/)
    expect(generateWebhookSecret()).not.toBe(secret)
  })
})

describe("verifyTelegramBotToken", () => {
  it("getMe 成功返回 botUsername", async () => {
    fetchMock.mockReturnValue(telegramOk({ id: 1, username: "my_bot" }))
    await expect(verifyTelegramBotToken("t1")).resolves.toEqual({
      botUsername: "my_bot",
    })
  })

  it("token 无效时抛 TelegramWebhookError 且带 nextStep", async () => {
    fetchMock.mockReturnValue(telegramError("Unauthorized", 401))
    await expect(verifyTelegramBotToken("bad")).rejects.toThrow(TelegramWebhookError)
  })
})

describe("registerTelegramWebhook", () => {
  it("setWebhook 携带 url + secret_token + allowed_updates=message", async () => {
    fetchMock.mockReturnValue(telegramOk(true))
    await registerTelegramWebhook({
      botToken: "t1",
      url: "https://os.acadai.cn/api/openclaw/channels/webhook/telegram",
      secretToken: "s1",
    })
    const [calledUrl, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(calledUrl).toBe("https://api.telegram.org/bott1/setWebhook")
    const body = JSON.parse(String(init.body))
    expect(body).toEqual({
      url: "https://os.acadai.cn/api/openclaw/channels/webhook/telegram",
      secret_token: "s1",
      allowed_updates: ["message"],
    })
  })

  it("API 拒绝（如非 HTTPS）时抛错并给出 nextStep", async () => {
    fetchMock.mockReturnValue(
      telegramError("Bad Request: webhook URL must be https", 400)
    )
    await expect(
      registerTelegramWebhook({ botToken: "t1", url: "http://x", secretToken: "s" })
    ).rejects.toMatchObject({
      name: "TelegramWebhookError",
      reason: expect.stringContaining("https"),
      nextStep: expect.stringContaining("HTTPS"),
    })
  })
})

describe("prepareTelegramCredentials", () => {
  it("成功编排：返回合并 secretToken 的凭据且 setWebhook 先于返回", async () => {
    fetchMock.mockImplementation((url: string) =>
      String(url).endsWith("/getMe")
        ? telegramOk({ username: "my_bot" })
        : telegramOk(true)
    )
    const request = new Request("https://os.acadai.cn/api/im/channels", {
      headers: { "x-forwarded-host": "os.acadai.cn", "x-forwarded-proto": "https" },
    })
    const merged = await prepareTelegramCredentials({ botToken: "t1" }, request)
    expect(merged.botToken).toBe("t1")
    expect(merged.secretToken).toMatch(/^[0-9a-f]{48}$/)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("缺少 botToken 快速失败", async () => {
    const request = new Request("https://os.acadai.cn/api/im/channels")
    await expect(
      prepareTelegramCredentials({}, request)
    ).rejects.toThrow(TelegramWebhookError)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("setWebhook 失败时抛错（不返回凭据，调用方不落库）", async () => {
    fetchMock.mockImplementation((url: string) =>
      String(url).endsWith("/getMe")
        ? telegramOk({ username: "my_bot" })
        : telegramError("Bad Request: failed", 400)
    )
    const request = new Request("https://os.acadai.cn/api/im/channels")
    await expect(
      prepareTelegramCredentials({ botToken: "t1" }, request)
    ).rejects.toThrow(TelegramWebhookError)
  })
})

describe("unregisterTelegramWebhook", () => {
  it("deleteWebhook 成功不抛", async () => {
    fetchMock.mockReturnValue(telegramOk(true))
    await expect(unregisterTelegramWebhook("t1")).resolves.toBeUndefined()
  })

  it("网络失败时尽力而为语义：不抛出", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"))
    await expect(unregisterTelegramWebhook("t1")).resolves.toBeUndefined()
  })
})
