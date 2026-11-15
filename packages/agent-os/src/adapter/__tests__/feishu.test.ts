/**
 * FeishuChannelAdapter 单元测试
 *
 * 覆盖：
 * 1. URL verification challenge（明文 JSON 模式，token 比对）
 * 2. 明文模式普通事件（v2.0 header.token + create_time 时间窗 / 旧版 body.token）
 * 3. 加密模式事件验签（HMAC：缺头 / 时间窗过期 / 签名不符 → false）
 * 4. 加密 payload：配置 Encrypt Key 时验签通过，未配置时 fail-closed
 * 5. parseIncomingMessage 文本消息
 * 6. parseIncomingMessage URL verification 占位返回
 * 7. parseIncomingMessage 错误体抛错
 * 8. buildSendPayload 文本消息结构
 */

import { describe, it, expect } from "vitest"
import { createHmac } from "node:crypto"
import { FeishuChannelAdapter } from "../channel"

const CREDS = {
  appId: "cli_test123",
  appSecret: "secret_test",
  verificationToken: "verify-token-abc",
  encryptKey: "encrypt-key-xyz",
}

/** 飞书普通事件签名：base64(HMAC-SHA256(encryptKey, `${ts}${nonce}${rawBody}`)) */
function feishuSignature(encryptKey: string, ts: string, nonce: string, rawBody: string): string {
  return createHmac("sha256", encryptKey).update(`${ts}${nonce}${rawBody}`, "utf8").digest("base64")
}

describe("FeishuChannelAdapter", () => {
  describe("verifyWebhook", () => {
    it("通过 url_verification + 正确 token", () => {
      const adapter = new FeishuChannelAdapter(CREDS)
      const body = JSON.stringify({
        type: "url_verification",
        challenge: "abc123",
        token: CREDS.verificationToken,
      })
      expect(adapter.verifyWebhook({}, body)).toBe(true)
    })

    it("url_verification 但 token 不匹配 → false", () => {
      const adapter = new FeishuChannelAdapter(CREDS)
      const body = JSON.stringify({
        type: "url_verification",
        challenge: "abc123",
        token: "WRONG",
      })
      expect(adapter.verifyWebhook({}, body)).toBe(false)
    })

    it("加密模式 (含 encrypt)：签名正确 → true（解密由接入层完成）", () => {
      const adapter = new FeishuChannelAdapter(CREDS)
      const body = JSON.stringify({ encrypt: "ciphertext-base64" })
      const ts = String(Math.floor(Date.now() / 1000))
      const nonce = "n-1"
      const headers = {
        "x-lark-request-timestamp": ts,
        "x-lark-request-nonce": nonce,
        "x-lark-signature": feishuSignature(CREDS.encryptKey, ts, nonce, body),
      }
      expect(adapter.verifyWebhook(headers, body)).toBe(true)
      expect(adapter.verifyWebhook({}, body)).toBe(false)
    })

    it("加密载荷但未配置 encryptKey → false（不降级为明文）", () => {
      const adapter = new FeishuChannelAdapter({
        appId: "a",
        appSecret: "s",
        verificationToken: "t",
      })
      const body = JSON.stringify({ encrypt: "ciphertext-base64" })
      expect(adapter.verifyWebhook({}, body)).toBe(false)
    })

    it("明文模式（无 encryptKey）：v2.0 header.token 匹配 + create_time 新鲜 → true", () => {
      const adapter = new FeishuChannelAdapter({
        appId: "a",
        appSecret: "s",
        verificationToken: "t",
      })
      const body = JSON.stringify({
        schema: "2.0",
        header: {
          event_type: "im.message.receive_v1",
          token: "t",
          create_time: String(Date.now()),
        },
        event: { sender: {}, message: {} },
      })
      expect(adapter.verifyWebhook({}, body)).toBe(true)
    })

    it("明文模式：header.token 不匹配 → false", () => {
      const adapter = new FeishuChannelAdapter({
        appId: "a",
        appSecret: "s",
        verificationToken: "t",
      })
      const body = JSON.stringify({
        schema: "2.0",
        header: {
          event_type: "im.message.receive_v1",
          token: "WRONG",
          create_time: String(Date.now()),
        },
        event: { sender: {}, message: {} },
      })
      expect(adapter.verifyWebhook({}, body)).toBe(false)
    })

    it("明文模式：v2.0 create_time 超过 ±5 分钟（重放）→ false", () => {
      const adapter = new FeishuChannelAdapter({
        appId: "a",
        appSecret: "s",
        verificationToken: "t",
      })
      const body = JSON.stringify({
        schema: "2.0",
        header: {
          event_type: "im.message.receive_v1",
          token: "t",
          create_time: String(Date.now() - 10 * 60 * 1000),
        },
        event: { sender: {}, message: {} },
      })
      expect(adapter.verifyWebhook({}, body)).toBe(false)
    })

    it("明文模式：旧版 schema body.token 匹配 → true", () => {
      const adapter = new FeishuChannelAdapter({
        appId: "a",
        appSecret: "s",
        verificationToken: "t",
      })
      const body = JSON.stringify({
        event: { sender: {}, message: {} },
        token: "t",
      })
      expect(adapter.verifyWebhook({}, body)).toBe(true)
    })

    it("明文模式：旧版 schema body.token 不匹配 → false", () => {
      const adapter = new FeishuChannelAdapter({
        appId: "a",
        appSecret: "s",
        verificationToken: "t",
      })
      const body = JSON.stringify({
        event: { sender: {}, message: {} },
        token: "WRONG",
      })
      expect(adapter.verifyWebhook({}, body)).toBe(false)
    })

    it("普通事件缺请求头 → false", () => {
      const adapter = new FeishuChannelAdapter(CREDS)
      const body = JSON.stringify({
        schema: "2.0",
        header: { event_type: "im.message.receive_v1" },
        event: { sender: {}, message: {} },
      })
      expect(adapter.verifyWebhook({}, body)).toBe(false)
    })

    it("普通事件签名正确（encryptKey 派生）→ true", () => {
      const adapter = new FeishuChannelAdapter(CREDS)
      const rawBody = JSON.stringify({
        schema: "2.0",
        header: { event_type: "im.message.receive_v1" },
        event: { sender: {}, message: {} },
      })
      const ts = String(Math.floor(Date.now() / 1000))
      const nonce = "n-abc"
      const sig = feishuSignature(CREDS.encryptKey, ts, nonce, rawBody)
      const headers = {
        "x-lark-request-timestamp": ts,
        "x-lark-request-nonce": nonce,
        "x-lark-signature": sig,
      }
      expect(adapter.verifyWebhook(headers, rawBody)).toBe(true)
    })

    it("普通事件签名不符 → false", () => {
      const adapter = new FeishuChannelAdapter(CREDS)
      const rawBody = JSON.stringify({
        schema: "2.0",
        header: { event_type: "im.message.receive_v1" },
        event: { sender: {}, message: {} },
      })
      const ts = String(Math.floor(Date.now() / 1000))
      const headers = {
        "x-lark-request-timestamp": ts,
        "x-lark-request-nonce": "n-abc",
        "x-lark-signature": "AAAAAA",
      }
      expect(adapter.verifyWebhook(headers, rawBody)).toBe(false)
    })

    it("普通事件时间窗过期（±5 分钟外）→ false", () => {
      const adapter = new FeishuChannelAdapter(CREDS)
      const rawBody = JSON.stringify({
        schema: "2.0",
        header: { event_type: "im.message.receive_v1" },
        event: { sender: {}, message: {} },
      })
      const ts = String(Math.floor(Date.now() / 1000) - 600) // 10 分钟前
      const sig = feishuSignature(CREDS.encryptKey, ts, "n-abc", rawBody)
      const headers = {
        "x-lark-request-timestamp": ts,
        "x-lark-request-nonce": "n-abc",
        "x-lark-signature": sig,
      }
      expect(adapter.verifyWebhook(headers, rawBody)).toBe(false)
    })

    it("body 非 JSON → false", () => {
      const adapter = new FeishuChannelAdapter(CREDS)
      expect(adapter.verifyWebhook({}, "not json")).toBe(false)
    })
  })

  describe("parseIncomingMessage", () => {
    const adapter = new FeishuChannelAdapter(CREDS)

    it("正常文本消息：解析为 IncomingMessage", () => {
      const body = {
        schema: "2.0",
        header: { event_type: "im.message.receive_v1", app_id: CREDS.appId },
        event: {
          sender: { sender_id: { open_id: "ou_user_1" } },
          message: {
            chat_id: "oc_chat_1",
            message_id: "om_msg_1",
            message_type: "text",
            content: JSON.stringify({ text: "hello" }),
          },
        },
      }
      const result = adapter.parseIncomingMessage(body)
      expect(result.channelType).toBe("feishu")
      expect(result.senderId).toBe("ou_user_1")
      expect(result.chatId).toBe("oc_chat_1")
      expect(result.messageId).toBe("om_msg_1")
      expect(result.messageType).toBe("text")
      expect(result.text).toBe("hello")
    })

    it("URL verification 占位：返回 challenge 文案", () => {
      const body = { type: "url_verification", challenge: "abc123", token: CREDS.verificationToken }
      const result = adapter.parseIncomingMessage(body)
      expect(result.channelType).toBe("feishu")
      expect(result.messageType).toBe("url_verification")
      expect(result.text).toBe("abc123")
    })

    it("缺 event 字段 → 抛错", () => {
      const body = { schema: "2.0", header: {} }
      expect(() => adapter.parseIncomingMessage(body)).toThrow(/event/)
    })

    it("非对象 body → 抛错", () => {
      expect(() => adapter.parseIncomingMessage("nope")).toThrow()
      expect(() => adapter.parseIncomingMessage(null)).toThrow()
    })
  })

  describe("buildSendPayload", () => {
    it("默认文本消息结构", () => {
      const adapter = new FeishuChannelAdapter(CREDS)
      const payload = adapter.buildSendPayload("ou_xyz", "hello") as Record<string, unknown>
      expect(payload.receive_id).toBe("ou_xyz")
      expect(payload.msg_type).toBe("text")
      const content = JSON.parse(payload.content as string)
      expect(content.text).toBe("hello")
    })

    it("extras 合并到 content", () => {
      const adapter = new FeishuChannelAdapter(CREDS)
      const payload = adapter.buildSendPayload("ou_xyz", "hi", { extras: { at: { user_id_list: ["ou_1"] } } }) as Record<string, unknown>
      const content = JSON.parse(payload.content as string)
      expect(content.text).toBe("hi")
      expect(content.at).toEqual({ user_id_list: ["ou_1"] })
    })
  })
})
