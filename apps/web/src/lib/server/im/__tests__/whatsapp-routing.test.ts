/**
 * whatsapp-routing 单测（2026-11-10 升级 2026.11.2）
 *
 * 红线：OpenClaw 默认 `session.dmScope=main` 时 WhatsApp 私聊落在
 * `agent:<id>:main`（键无渠道段），必须靠 `[WhatsApp ...]` 信封识别并路由；
 * 否则扫码成功但私聊入站全部静默丢弃。
 */
import { describe, expect, it } from "vitest"
import {
  isMainScopeSessionKey,
  isWhatsappSessionKey,
  parseWhatsappEnvelopeText,
  parseWhatsappSessionKey,
  resolveWhatsappInboundTarget,
} from "../whatsapp-routing"

describe("会话键识别", () => {
  it("isWhatsappSessionKey 只认 whatsapp 段", () => {
    expect(isWhatsappSessionKey("agent:a:whatsapp:direct:8613800000000")).toBe(true)
    expect(isWhatsappSessionKey("agent:a:whatsapp:default:group:123@g.us")).toBe(true)
    expect(isWhatsappSessionKey("agent:a:telegram:direct:x")).toBe(false)
    expect(isWhatsappSessionKey("agent:a:main")).toBe(false)
  })

  it("isMainScopeSessionKey 只认 agent:<id>:main", () => {
    expect(isMainScopeSessionKey("agent:a:main")).toBe(true)
    expect(isMainScopeSessionKey("agent:a:whatsapp:direct:x")).toBe(false)
  })

  it("parseWhatsappSessionKey 兼容 per-channel / per-account / 4 段 DM", () => {
    expect(parseWhatsappSessionKey("agent:a:whatsapp:direct:8613800000000")).toEqual({
      chatType: "direct",
      peerId: "8613800000000",
      accountSegment: null,
    })
    expect(parseWhatsappSessionKey("agent:a:whatsapp:work:direct:8613800000000")).toEqual({
      chatType: "direct",
      peerId: "8613800000000",
      accountSegment: "work",
    })
    expect(parseWhatsappSessionKey("agent:a:whatsapp:group:123@g.us")).toEqual({
      chatType: "group",
      peerId: "123@g.us",
      accountSegment: null,
    })
    expect(parseWhatsappSessionKey("agent:a:whatsapp:8613800000000")).toEqual({
      chatType: "direct",
      peerId: "8613800000000",
      accountSegment: null,
    })
    expect(parseWhatsappSessionKey("agent:a:main")).toBeNull()
  })
})

describe("信封解析", () => {
  it("JID 发送者 / E.164 发送者 / 昵称+JID", () => {
    expect(parseWhatsappEnvelopeText("[WhatsApp 123 2026-11-10] 123@g.us: hello")).toEqual({
      body: "hello",
      senderHint: "123@g.us",
      isSelfEcho: false,
    })
    expect(parseWhatsappEnvelopeText("[WhatsApp 123 2026-11-10] +8613800000000: hi")).toEqual({
      body: "hi",
      senderHint: "+8613800000000",
      isSelfEcho: false,
    })
    expect(parseWhatsappEnvelopeText("[WhatsApp 123 2026-11-10] Alice (123@s.whatsapp.net): yo")).toEqual({
      body: "yo",
      senderHint: "123@s.whatsapp.net",
      isSelfEcho: false,
    })
  })

  it("(self) 回声", () => {
    expect(parseWhatsappEnvelopeText("(self): hello")).toMatchObject({ isSelfEcho: true })
    expect(parseWhatsappEnvelopeText("[WhatsApp 123 2026-11-10] (self): hello")).toMatchObject({
      isSelfEcho: true,
    })
  })

  it("普通正文不会被误剥 sender", () => {
    expect(parseWhatsappEnvelopeText("note: 明天开会")).toEqual({
      body: "note: 明天开会",
      senderHint: null,
      isSelfEcho: false,
    })
  })
})

describe("resolveWhatsappInboundTarget", () => {
  it("whatsapp DM 键：chatId=senderId=peerId", () => {
    expect(
      resolveWhatsappInboundTarget(
        "agent:a:whatsapp:direct:8613800000000",
        "[WhatsApp 123 2026-11-10] +8613800000000: hi",
      ),
    ).toEqual({
      chatType: "direct",
      chatId: "8613800000000",
      senderId: "8613800000000",
      body: "hi",
    })
  })

  it("whatsapp 群键：chatId=群 JID，senderId=信封发送者", () => {
    expect(
      resolveWhatsappInboundTarget(
        "agent:a:whatsapp:group:123@g.us",
        "[WhatsApp 123 2026-11-10] 456@s.whatsapp.net: hello group",
      ),
    ).toEqual({
      chatType: "group",
      chatId: "123@g.us",
      senderId: "456@s.whatsapp.net",
      body: "hello group",
    })
  })

  it("main 主会话 + WhatsApp 信封 → 从信封取对端", () => {
    expect(
      resolveWhatsappInboundTarget(
        "agent:a:main",
        "[WhatsApp 123 2026-11-10] +8613800000000: hi from main",
      ),
    ).toEqual({
      chatType: "direct",
      chatId: "+8613800000000",
      senderId: "+8613800000000",
      body: "hi from main",
    })
  })

  it("main 主会话 + 非 WhatsApp 正文 → null（防串渠道）", () => {
    expect(resolveWhatsappInboundTarget("agent:a:main", "web 聊天消息")).toBeNull()
    expect(
      resolveWhatsappInboundTarget("agent:a:main", "[Telegram 123] +8613800000000: hi"),
    ).toBeNull()
  })

  it("自身回声 / 空正文 / 群缺发送者 → null", () => {
    expect(resolveWhatsappInboundTarget("agent:a:whatsapp:direct:x", "(self): hi")).toBeNull()
    expect(resolveWhatsappInboundTarget("agent:a:whatsapp:direct:x", "   ")).toBeNull()
    expect(
      resolveWhatsappInboundTarget("agent:a:whatsapp:group:123@g.us", "[WhatsApp 1 2] no sender"),
    ).toBeNull()
  })
})
