/**
 * whatsapp-qr-login 单测（2026-11-10 接入审查）
 *
 * 覆盖契约：
 * - start/wait 的 RPC 参数与返回映射（二维码 data URL / alreadyLinked）
 * - 网关错误中文化（runtime_missing / permission_denied / timeout）
 * - channels.status 多形态手机号提取
 * - logout 调用 channels.logout
 * - 网关未启用时 fail-closed（gateway_disabled），不静默假成功
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

const gateway = vi.hoisted(() => {
  const request = vi.fn()
  return {
    request,
    client: {
      isConnected: () => true,
      onStateChange: () => () => {},
      request,
    },
    ensure: vi.fn(),
  }
})

vi.mock("@/lib/server/adapters/openclaw/gateway-ws-client", () => ({
  ensureGatewayWsStarted: gateway.ensure,
  getGatewayWsClient: () => gateway.client,
}))

import {
  logoutWhatsApp,
  mapGatewayLoginError,
  readWhatsAppLinkState,
  startWhatsAppQrLogin,
  waitWhatsAppQrLogin,
  WhatsAppQrUnavailableError,
} from "../whatsapp-qr-login"

beforeEach(() => {
  gateway.request.mockReset()
  gateway.ensure.mockReset()
  gateway.ensure.mockReturnValue(gateway.client)
})

describe("startWhatsAppQrLogin", () => {
  it("返回网关二维码 PNG data URL，并带上 channel/accountId 参数", async () => {
    gateway.request.mockResolvedValue({
      qrDataUrl: "data:image/png;base64,AAAA",
      message: "Scan this QR in WhatsApp → Linked Devices.",
    })
    const result = await startWhatsAppQrLogin()
    expect(result.qrDataUrl).toBe("data:image/png;base64,AAAA")
    expect(result.alreadyLinked).toBe(false)
    expect(gateway.request).toHaveBeenCalledWith(
      "web.login.start",
      expect.objectContaining({ channel: "whatsapp", accountId: "default", force: false }),
      expect.objectContaining({ timeoutMs: expect.any(Number) }),
    )
  })

  it("网关报告已绑定（无二维码）→ alreadyLinked=true，不抛错", async () => {
    gateway.request.mockResolvedValue({
      message: "WhatsApp is already linked (+8613800000000). Say “relink” if you want a fresh QR.",
    })
    const result = await startWhatsAppQrLogin()
    expect(result.alreadyLinked).toBe(true)
    expect(result.qrDataUrl).toBeNull()
  })

  it("provider 缺失 → runtime_missing（提示升级到 2026.11.2）", async () => {
    gateway.request.mockRejectedValue(new Error("web login provider is not available"))
    await expect(startWhatsAppQrLogin()).rejects.toMatchObject({
      name: "WhatsAppQrUnavailableError",
      reason: "runtime_missing",
    })
    // 用户可读信息必须包含升级动作
    await expect(startWhatsAppQrLogin()).rejects.toThrow(/2026\.11\.2/)
  })

  it("缺少 operator.admin → permission_denied", async () => {
    gateway.request.mockRejectedValue(new Error("missing scope: operator.admin"))
    await expect(startWhatsAppQrLogin()).rejects.toMatchObject({
      reason: "permission_denied",
    })
  })

  it("网关未启用（ensure 返回 null）→ gateway_disabled", async () => {
    gateway.ensure.mockReturnValue(null)
    await expect(startWhatsAppQrLogin()).rejects.toMatchObject({
      reason: "gateway_disabled",
    })
  })
})

describe("waitWhatsAppQrLogin", () => {
  it("二维码轮换时返回新图；未传 currentQrDataUrl 时不带该字段", async () => {
    gateway.request.mockResolvedValue({
      connected: false,
      qrDataUrl: "data:image/png;base64,BBBB",
      message: "QR refreshed.",
    })
    const result = await waitWhatsAppQrLogin({ timeoutMs: 5000 })
    expect(result.qrDataUrl).toBe("data:image/png;base64,BBBB")
    const params = gateway.request.mock.calls[0][1] as Record<string, unknown>
    expect(params.currentQrDataUrl).toBeUndefined()
    expect(params.channel).toBe("whatsapp")
  })

  it("扫码成功 → connected=true", async () => {
    gateway.request.mockResolvedValue({ connected: true, message: "✅ Linked! WhatsApp is ready." })
    await expect(waitWhatsAppQrLogin()).resolves.toMatchObject({ connected: true })
  })
})

describe("readWhatsAppLinkState", () => {
  it("从 self.e164 提取手机号", async () => {
    gateway.request.mockResolvedValue({
      channelAccounts: {
        whatsapp: [
          { accountId: "default", linked: true, connected: true, running: true, self: { e164: "+8613800000000" } },
        ],
      },
    })
    const state = await readWhatsAppLinkState()
    expect(state).toMatchObject({ linked: true, connected: true, phone: "+8613800000000" })
  })

  it("从 self.jid 兜底提取手机号", async () => {
    gateway.request.mockResolvedValue({
      channelAccounts: {
        whatsapp: [{ accountId: "default", linked: true, self: { jid: "8613800000000:12@s.whatsapp.net" } }],
      },
    })
    await expect(readWhatsAppLinkState()).resolves.toMatchObject({ phone: "+8613800000000" })
  })

  it("网关不可达 → 降级为未绑定，不抛错", async () => {
    gateway.request.mockRejectedValue(new Error("not_connected"))
    await expect(readWhatsAppLinkState()).resolves.toMatchObject({
      linked: false,
      connected: false,
      phone: null,
    })
  })
})

describe("logoutWhatsApp", () => {
  it("调用 channels.logout 并带上 channel/accountId", async () => {
    gateway.request.mockResolvedValue({})
    await logoutWhatsApp()
    expect(gateway.request).toHaveBeenCalledWith(
      "channels.logout",
      { channel: "whatsapp", accountId: "default" },
      expect.objectContaining({ timeoutMs: expect.any(Number) }),
    )
  })
})

describe("mapGatewayLoginError", () => {
  it("超时映射为 gateway_error 并提示代理检查", () => {
    const mapped = mapGatewayLoginError(new Error("Gateway 请求超时 (40000ms): web.login.start"))
    expect(mapped).toBeInstanceOf(WhatsAppQrUnavailableError)
    expect(mapped.reason).toBe("gateway_error")
    expect(mapped.message).toMatch(/HTTPS_PROXY|NO_PROXY|超时/)
  })
})
