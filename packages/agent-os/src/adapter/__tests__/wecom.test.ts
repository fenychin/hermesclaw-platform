/**
 * WecomChannelAdapter 单元测试
 *
 * 覆盖：
 * 1. URL 验证 (echostr) 验签：SHA1(sort([token, timestamp, nonce, echostr]))
 * 2. 普通事件验签（fail-closed：msg_signature 必须与 token 派生的签名一致）
 * 3. 加密模式（Encrypt 字段）→ 拒绝
 * 4. token 缺失 → 全部拒绝
 * 5. body 非 JSON → 拒绝
 * 6. parseIncomingMessage 明文文本
 * 7. parseIncomingMessage 错误体抛错
 * 8. buildSendPayload 文本结构（含 agentid）
 */

import { describe, it, expect } from "vitest"
import { createHash } from "node:crypto"
import { WecomChannelAdapter } from "../channel"

const CREDS = {
  corpId: "ww_corp123",
  corpSecret: "secret",
  agentId: "1000002",
  token: "callback-token",
}

/** 企微签名：token/timestamp/nonce/msg 字典序排序后拼接并 SHA1（hex 小写） */
function wecomSignature(token: string, ts: string, nonce: string, msg: string): string {
  const raw = [token, ts, nonce, msg].sort().join("")
  return createHash("sha1").update(raw, "utf8").digest("hex")
}

describe("WecomChannelAdapter", () => {
  describe("verifyWebhook", () => {
    it("URL 验证 echostr + 合法 msg_signature → true", () => {
      const adapter = new WecomChannelAdapter(CREDS)
      const ts = "1700000000"
      const nonce = "n1"
      const body = JSON.stringify({ echostr: "echo-xyz" })
      const sig = wecomSignature(CREDS.token, ts, nonce, "echo-xyz")
      const headers = { timestamp: ts, nonce, msg_signature: sig }
      expect(adapter.verifyWebhook(headers, body)).toBe(true)
    })

    it("URL 验证 echostr 但签名不符 → false", () => {
      const adapter = new WecomChannelAdapter(CREDS)
      const ts = "1700000000"
      const body = JSON.stringify({ echostr: "echo-xyz" })
      const headers = { timestamp: ts, nonce: "n1", msg_signature: "deadbeef" }
      expect(adapter.verifyWebhook(headers, body)).toBe(false)
    })

    it("URL 验证缺 timestamp/nonce/签名头 → false", () => {
      const adapter = new WecomChannelAdapter(CREDS)
      const body = JSON.stringify({ echostr: "echo-xyz" })
      expect(adapter.verifyWebhook({}, body)).toBe(false)
    })

    it("URL 验证但 echostr 空 → false", () => {
      const adapter = new WecomChannelAdapter(CREDS)
      const ts = "1700000000"
      const body = JSON.stringify({ echostr: "" })
      const headers = { timestamp: ts, nonce: "n1", msg_signature: "anything" }
      expect(adapter.verifyWebhook(headers, body)).toBe(false)
    })

    it("加密模式 (Encrypt 字段) → false", () => {
      const adapter = new WecomChannelAdapter(CREDS)
      const ts = "1700000000"
      const body = JSON.stringify({ Encrypt: "..." })
      const headers = { timestamp: ts, nonce: "n1", msg_signature: "anything" }
      expect(adapter.verifyWebhook(headers, body)).toBe(false)
    })

    it("普通事件缺 msg_signature 头 → false", () => {
      const adapter = new WecomChannelAdapter(CREDS)
      const body = JSON.stringify({ FromUserName: "u1", MsgType: "text", Content: "hi", MsgId: "m1", CreateTime: 1700000000 })
      expect(adapter.verifyWebhook({}, body)).toBe(false)
    })

    it("普通事件 msg_signature 与 token 派生签名一致 → true", () => {
      const adapter = new WecomChannelAdapter(CREDS)
      const rawBody = JSON.stringify({ FromUserName: "u1", MsgType: "text", Content: "hi", MsgId: "m1", CreateTime: 1700000000 })
      const ts = "1700000000"
      const nonce = "n2"
      const sig = wecomSignature(CREDS.token, ts, nonce, rawBody)
      const headers = { timestamp: ts, nonce, msg_signature: sig }
      expect(adapter.verifyWebhook(headers, rawBody)).toBe(true)
    })

    it("普通事件 msg_signature 伪造 → false", () => {
      const adapter = new WecomChannelAdapter(CREDS)
      const rawBody = JSON.stringify({ FromUserName: "u1", MsgType: "text", Content: "hi", MsgId: "m1", CreateTime: 1700000000 })
      const headers = { timestamp: "1700000000", nonce: "n2", msg_signature: "fake-signature" }
      expect(adapter.verifyWebhook(headers, rawBody)).toBe(false)
    })

    it("未配置 token 时普通事件 → false（fail-closed）", () => {
      const adapter = new WecomChannelAdapter({ corpId: "c", corpSecret: "s", agentId: "1" })
      const rawBody = JSON.stringify({ FromUserName: "u1", MsgType: "text", Content: "hi" })
      const headers = { timestamp: "1700000000", nonce: "n2", msg_signature: "anything" }
      expect(adapter.verifyWebhook(headers, rawBody)).toBe(false)
    })

    it("body 非 JSON → false", () => {
      const adapter = new WecomChannelAdapter(CREDS)
      expect(adapter.verifyWebhook({}, "<xml></xml>")).toBe(false)
    })
  })

  describe("parseIncomingMessage", () => {
    const adapter = new WecomChannelAdapter(CREDS)

    it("正常文本消息", () => {
      const body = {
        FromUserName: "UserA",
        ChatId: "ChatX",
        MsgId: "msg-12345",
        MsgType: "text",
        Content: "hello",
        CreateTime: 1700000000,
        AgentID: 1000002,
      }
      const result = adapter.parseIncomingMessage(body)
      expect(result.channelType).toBe("wecom")
      expect(result.senderId).toBe("UserA")
      expect(result.chatId).toBe("ChatX")
      expect(result.messageId).toBe("msg-12345")
      expect(result.messageType).toBe("text")
      expect(result.text).toBe("hello")
      expect(result.timestamp).toBe(1700000000 * 1000)
    })

    it("非对象 body → 抛错", () => {
      expect(() => adapter.parseIncomingMessage("string")).toThrow()
      expect(() => adapter.parseIncomingMessage(undefined)).toThrow()
    })

    it("字段缺失时使用合理默认值", () => {
      const body = {}
      const result = adapter.parseIncomingMessage(body)
      expect(result.channelType).toBe("wecom")
      expect(result.senderId).toBe("")
      expect(result.messageId).toBe("")
      expect(result.messageType).toBe("unknown")
    })
  })

  describe("buildSendPayload", () => {
    it("默认文本结构 + agentid", () => {
      const adapter = new WecomChannelAdapter(CREDS)
      const payload = adapter.buildSendPayload("UserA", "hi") as Record<string, unknown>
      expect(payload.touser).toBe("UserA")
      expect(payload.msgtype).toBe("text")
      expect(payload.agentid).toBe(1000002)
      expect(payload.content).toBe("hi")
    })

    it("可选 msgType", () => {
      const adapter = new WecomChannelAdapter(CREDS)
      const payload = adapter.buildSendPayload("UserA", "title", { msgType: "markdown" }) as Record<string, unknown>
      expect(payload.msgtype).toBe("markdown")
    })
  })
})
