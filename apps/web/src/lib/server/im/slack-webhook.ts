/**
 * Slack IM 入站适配器（Events API，2026-11-11）
 *
 * 背景：此前 Slack 只作为「官方办公应用」通过 OAuth + MCP 工具出站，个人 IM
 * 网格里的 Slack Bot Token 表单没有入站/出站链路（`sendChannelReply` 直接
 * fallthrough），保存成功也收发不通。本模块补齐 Events API：
 * - 验签：X-Slack-Signature = v0=HMAC_SHA256(signingSecret, `v0:${ts}:${body}`)
 *   + 5 分钟时间窗防重放
 * - URL 验证：type=url_verification → 回 { challenge }
 * - 消息：event_callback / message（IM、MPIM、频道）与 app_mention
 * - 回执：事件里的 channel 即回复目标，出站走 chat.postMessage（outbound.ts）
 *
 * Slack 官方要求 3 秒内 200 ACK；本适配器只做解析，路由/ACK 仍在 webhook 路由，
 * 真实 LLM 回合由 runInboundPipeline 异步派发。
 *
 * @module im/slack-webhook
 */

import crypto from "crypto"
import type { IncomingMessage, MessageChannel, SendOpts } from "@orrix/agent-os/adapter"

export interface SlackCredentials {
  botToken: string
  /** Slack App → Basic Information → App Credentials → Signing Secret */
  signingSecret: string
  /** 保存时 auth.test 自动回填，用于校验事件归属 */
  teamId?: string
  /** Bot 自身 user id：过滤自己的消息，避免回环 */
  botUserId?: string
}

export const SLACK_SIGNATURE_WINDOW_SEC = 300

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8")
  const right = Buffer.from(b, "utf8")
  if (left.length !== right.length) return false
  return crypto.timingSafeEqual(left, right)
}

/** Slack Events API 签名校验（v0 scheme + 5 分钟时间窗） */
export function verifySlackSignature(input: {
  signingSecret: string
  timestamp: string | undefined
  signature: string | undefined
  rawBody: string
  nowSec?: number
}): boolean {
  const ts = input.timestamp?.trim()
  const sig = input.signature?.trim()
  if (!input.signingSecret || !ts || !sig) return false
  if (!/^\d+$/.test(ts)) return false
  const now = input.nowSec ?? Math.floor(Date.now() / 1000)
  if (Math.abs(now - Number(ts)) > SLACK_SIGNATURE_WINDOW_SEC) return false
  const base = `v0:${ts}:${input.rawBody}`
  const expected = `v0=${crypto
    .createHmac("sha256", input.signingSecret)
    .update(base, "utf8")
    .digest("hex")}`
  return safeEqual(expected, sig)
}

export class SlackChannelAdapter implements MessageChannel {
  readonly channelType = "slack" as const
  private readonly creds: SlackCredentials

  constructor(creds: SlackCredentials) {
    this.creds = creds
  }

  verifyWebhook(headers: Record<string, string>, body: string): boolean {
    return verifySlackSignature({
      signingSecret: this.creds.signingSecret,
      timestamp: headers["x-slack-request-timestamp"],
      signature: headers["x-slack-signature"],
      rawBody: body,
    })
  }

  parseIncomingMessage(body: unknown): IncomingMessage {
    if (!isObject(body)) {
      throw new Error("Slack 消息体格式错误：根节点必须是对象")
    }

    // URL 验证握手
    if (body.type === "url_verification") {
      return {
        channelType: "slack",
        senderId: "",
        messageId: "url_verification",
        messageType: "url_verification",
        text: typeof body.challenge === "string" ? body.challenge : "",
        timestamp: Date.now(),
        raw: body,
      }
    }

    if (body.type !== "event_callback") {
      throw new Error(`不支持的 Slack 顶层 type: ${String(body.type)}`)
    }
    if (this.creds.teamId && typeof body.team_id === "string" && body.team_id !== this.creds.teamId) {
      throw new Error("Slack team_id 与当前渠道凭据不匹配")
    }

    const event = isObject(body.event) ? body.event : null
    if (!event) throw new Error("Slack event_callback 缺少 event")
    const type = typeof event.type === "string" ? event.type : ""
    if (type !== "message" && type !== "app_mention") {
      throw new Error(`不支持的 Slack event.type: ${type}`)
    }
    // 忽略机器人/编辑/系统消息；只处理真人文本
    if (typeof event.subtype === "string" && event.subtype.length > 0) {
      throw new Error(`忽略 Slack subtype: ${event.subtype}`)
    }
    if (typeof event.bot_id === "string" || isObject(event.bot_profile)) {
      throw new Error("忽略 Slack bot 消息")
    }
    const userId = typeof event.user === "string" ? event.user : ""
    if (!userId) throw new Error("Slack 消息缺少 event.user")
    if (this.creds.botUserId && userId === this.creds.botUserId) {
      throw new Error("忽略 Slack 自身消息")
    }

    const rawText = typeof event.text === "string" ? event.text : ""
    // app_mention 文本形如 `<@U123> 你好`，去掉 @bot 前缀
    const text =
      type === "app_mention"
        ? rawText.replace(/<@[A-Z0-9]+>/gi, "").trim()
        : rawText.trim()
    if (!text) throw new Error("Slack 消息正文为空")

    const channelId = typeof event.channel === "string" ? event.channel : ""
    const ts = typeof event.ts === "string" ? event.ts : ""
    const messageId =
      (typeof event.client_msg_id === "string" && event.client_msg_id) ||
      (typeof body.event_id === "string" && body.event_id) ||
      ts

    return {
      channelType: "slack",
      senderId: userId,
      chatId: channelId || undefined,
      messageId,
      messageType: "text",
      text,
      timestamp: ts ? Math.floor(Number(ts) * 1000) : Date.now(),
      raw: body,
    }
  }

  buildSendPayload(target: string, body: string, opts?: SendOpts): unknown {
    return {
      channel: target,
      text: body,
      ...(opts?.extras ?? {}),
    }
  }
}
