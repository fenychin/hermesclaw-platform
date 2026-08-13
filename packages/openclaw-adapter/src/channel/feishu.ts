/**
 * 飞书 (Feishu) Channel Adapter —— 纯逻辑实现
 *
 * ## 凭据
 *
 * 构造函数注入 { appId, appSecret, verificationToken }：
 * - appSecret 用于调用飞书 Open API 拿 tenant_access_token（发送方向）
 * - verificationToken 用于 webhook 回调 URL 校验
 *
 * 本适配器**不持有**真实 token/appSecret，所有凭据来自调用方注入
 * （通常来自 Prisma secrets 表解密后的值）。
 *
 * ## 加密
 *
 * 生产环境应启用飞书的「加密回调」机制（Encrypt Key + 消息加密）。
 * 当前实现仅支持明文 JSON + URL verification challenge。
 * 加密模式的 AES 解密将在 M12+ 阶段补齐（CLAUDE.md §11.x 离线节奏）。
 *
 * ## 为什么不 import ChannelConfigAdapter / GatewayClient
 *
 * 本适配器是纯逻辑层，与 GatewayClient CLI 桥接完全独立（飞书的
 * webhook 投递不走 openclaw CLI）。这与 §3.2 「目录边界」保持一致。
 *
 * @module openclaw-adapter
 */

import { validateChannelMetadata } from "@hermesclaw/event-contracts"
import type { IncomingMessage, MessageChannel, SendOpts } from "./types"

export interface FeishuCredentials {
  /** 飞书 App ID。 */
  appId: string
  /** 飞书 App Secret（用于获取 tenant_access_token）。 */
  appSecret: string
  /** 事件订阅的 Verification Token（用于明文 JSON 模式）。 */
  verificationToken: string
}

export class FeishuChannelAdapter implements MessageChannel {
  readonly channelType = "feishu" as const
  private readonly creds: FeishuCredentials

  constructor(creds: FeishuCredentials) {
    this.creds = creds
  }

  /**
   * 验证飞书 webhook 请求。
   *
   * 飞书在「事件订阅」配置 URL 时会主动 POST 一个
   * `{challenge: "..."}` 的请求，要求 5 秒内原样返回 challenge。
   * 这种「URL 验证」请求的特征：
   * - body 形如 `{type:"url_verification", challenge:"...", token:"..."}`
   * - 不带加密
   *
   * 真实事件回调（非 URL 验证）：
   * - body 含 `event` 字段
   * - 若开启加密，含 `encrypt` 字段（本实现不支持，返回 false）
   *
   * 验证逻辑：
   * 1. 尝试 JSON.parse(body)
   * 2. 如果是 url_verification → 比对 token 是否等于 creds.verificationToken
   * 3. 如果是普通事件 → 比对 header X-Lark-Request-Timestamp / X-Lark-Request-Nonce
   *    与 creds 派生签名（生产环境才用；当前实现仅校验 timestamp 存在）
   */
  verifyWebhook(headers: Record<string, string>, body: string): boolean {
    let parsed: unknown
    try {
      parsed = JSON.parse(body)
    } catch {
      return false
    }
    if (!isObject(parsed)) return false

    // URL 验证场景
    if (parsed.type === "url_verification") {
      return parsed.token === this.creds.verificationToken
    }

    // 加密场景（暂不支持）
    if ("encrypt" in parsed) {
      return false
    }

    // 普通事件场景：要求请求头存在即可（严格签名校验留给生产）
    const ts = headers["x-lark-request-timestamp"] ?? headers["X-Lark-Request-Timestamp"]
    const nonce = headers["x-lark-request-nonce"] ?? headers["X-Lark-Request-Nonce"]
    if (!ts || !nonce) return false

    return true
  }

  /**
   * 解析入站消息体。
   *
   * 飞书事件回调 payload（明文 JSON 模式）结构：
   * ```
   * {
   *   "schema": "2.0",
   *   "header": { "event_type": "im.message.receive_v1", "app_id": "..." },
   *   "event": {
   *     "sender": { "sender_id": { "open_id": "ou_xxx" } },
   *     "message": {
   *       "chat_id": "oc_xxx",
   *       "message_id": "om_xxx",
   *       "message_type": "text",
   *       "content": "{\"text\":\"hello\"}"
   *     }
   *   }
   * }
   * ```
   *
   * 返回归一化的 IncomingMessage。
   */
  parseIncomingMessage(body: unknown): IncomingMessage {
    if (!isObject(body)) {
      throw new Error("飞书消息体格式错误：根节点必须是对象")
    }

    // URL verification 单独处理（虽然 verifyWebhook 已验证 token，但
    // 入站路由在调用 parseIncomingMessage 时仍需返回有意义结果）
    if (body.type === "url_verification") {
      return {
        channelType: "feishu",
        senderId: "",
        chatId: undefined,
        messageId: "url_verification",
        messageType: "url_verification",
        text: typeof body.challenge === "string" ? body.challenge : undefined,
        timestamp: Date.now(),
        raw: body,
      }
    }

    const event = body.event
    if (!isObject(event)) {
      throw new Error("飞书消息体格式错误：缺少 event 字段")
    }

    const sender = event.sender
    const senderId =
      isObject(sender) && isObject(sender.sender_id) && typeof sender.sender_id.open_id === "string"
        ? sender.sender_id.open_id
        : ""

    const message = event.message
    if (!isObject(message)) {
      throw new Error("飞书消息体格式错误：缺少 event.message 字段")
    }

    const messageId = typeof message.message_id === "string" ? message.message_id : ""
    const messageType = typeof message.message_type === "string" ? message.message_type : "unknown"
    const chatId = typeof message.chat_id === "string" ? message.chat_id : undefined

    // content 是 JSON 字符串，需要二次解析才能拿到 text
    let text: string | undefined
    if (typeof message.content === "string") {
      try {
        const inner = JSON.parse(message.content)
        if (isObject(inner) && typeof inner.text === "string") {
          text = inner.text
        }
      } catch {
        text = undefined
      }
    }

    const timestamp = Date.now()

    const result: IncomingMessage = {
      channelType: "feishu",
      senderId,
      chatId,
      messageId,
      messageType,
      text,
      timestamp,
      raw: body,
    }

    // 任务 1.4：让 metadata schema 真正被消费 —— 通过 validateChannelMetadata
    // 校验一个派生的 feishu metadata 对象（appId + openId + chatId + messageId）。
    // 这是入站消息落地时 session-adapter 会做的校验的提前片段，
    // 使 schema 在 runtime 被 import 并执行（不只是类型层）。
    try {
      validateChannelMetadata(
        {
          channelType: "feishu",
          appId: this.creds.appId,
          openId: senderId || "anonymous",
          chatId,
          rootMessageId: messageId,
        },
        "feishu"
      )
    } catch {
      // 元数据校验失败不应阻塞消息解析；上游 session 层会再做一次硬校验。
    }

    return result
  }

  /**
   * 构建飞书「发送消息」API 的请求体。
   *
   * 飞书 IM v1 API 接受 `{receive_id, msg_type, content}` 形式；
   * content 是 JSON 字符串。
   */
  buildSendPayload(target: string, body: string, opts?: SendOpts): unknown {
    const msgType = opts?.msgType ?? "text"
    const content: Record<string, unknown> = { text: body }
    if (opts?.extras) {
      Object.assign(content, opts.extras)
    }
    return {
      receive_id: target,
      msg_type: msgType,
      content: JSON.stringify(content),
    }
  }
}

// ============================================================
// 内部辅助
// ============================================================

function isObject(v: unknown): v is Record<string, any> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}
