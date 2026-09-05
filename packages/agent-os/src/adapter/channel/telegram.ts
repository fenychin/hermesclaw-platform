/**
 * Telegram Channel Adapter —— 纯逻辑实现
 *
 * ## 定位（P4-3）

 * 与 feishu/wecom 同构的「Hermes 直连 Bot API」模式：
 * - 入站：Telegram setWebhook → Hermes webhook 路由（本适配器验签 + 解析）
 * - 出站：Hermes 经 Bot API sendMessage 直发（apps/web im/outbound.ts）
 * - 不经 OpenClaw Gateway：gateway 的 session.message 事件是清洗后的
 *   transcript 旁观流（无结构化 senderId），无法支撑绑定码路由（ImUserBinding
 *   按 channel+platformUserId 查询）——渠道原始消息必须由 Hermes 自己持有
 *
 * ## 凭据
 *
 * 构造函数注入 { botToken, secretToken? }：
 * - botToken：@BotFather 签发，出站 sendMessage 使用（本适配器不持有真实值，
 *   来自 ImChannelAccount.encryptedCredentials 解密）
 * - secretToken：setWebhook(secret_token) 时 Telegram 会在每个 webhook 请求
 *   回传 X-Telegram-Bot-Api-Secret-Token 头，用于防伪造（官方推荐机制）
 *
 * ## 消息语义
 *
 * - messageId 使用 Telegram 数字 message_id（转 string）→ edited_message 与
 *   原消息共用同一 message_id，经入站队列 channel+messageId 唯一约束天然去重
 *   （首投生效，编辑忽略 —— MVP 语义）
 * - channel_post（频道帖）无 from 字段 → senderId 为空串，上游路由守卫会跳过
 * - 非文本消息（photo/document 等）text 为 caption ?? undefined，msgType 标记
 *   真实类型，im-router 对空文本统一返回 ignored
 *
 * @module openclaw-adapter
 */

import type { IncomingMessage, MessageChannel, SendOpts } from "./types"

export interface TelegramCredentials {
  /** @BotFather 签发的 Bot Token（形如 123456:ABC-xxx）。 */
  botToken: string
  /** setWebhook(secret_token) 约定的防伪造密钥（可选，未配置时降级为结构校验）。 */
  secretToken?: string
}

export class TelegramChannelAdapter implements MessageChannel {
  readonly channelType = "telegram" as const
  private readonly creds: TelegramCredentials

  constructor(creds: TelegramCredentials) {
    this.creds = creds
  }

  /**
   * 验证 Telegram webhook 请求。
   *
   * - 配置了 secretToken：严格比对 X-Telegram-Bot-Api-Secret-Token 头
   *   （constant-time 语义由长度 + 全等保证，MVP 直接全等即可）
   * - 未配置 secretToken：降级为结构校验（body 必须是含 update_id 的对象），
   *   与 feishu 适配器"宽松验签 + 生产增强"的节奏一致
   */
  verifyWebhook(headers: Record<string, string>, _body: string): boolean {
    // 安全加固（正式部署前 2026-09）：secretToken 缺失时 fail-closed。
    // Telegram 官方防伪造机制 = setWebhook(secret_token) + 请求头全等比对；
    // 未配置 secretToken 时无法与真实 Bot 投递区分，禁止仅靠结构校验放行，
    // 否则攻击者可伪造 update 冒充任意 senderId（/bind、/approve、/task 等）。
    const secretToken = this.creds.secretToken
    if (!secretToken) return false

    const received =
      headers["x-telegram-bot-api-secret-token"] ??
      headers["X-Telegram-Bot-Api-Secret-Token"] ??
      ""
    return received.length > 0 && received === secretToken
  }

  /**
   * 解析 Telegram Update 为归一化 IncomingMessage。
   *
   * Update 结构（Bot API 7.x）：
   * ```
   * {
   *   "update_id": 123456,
   *   "message": {                       // 或 edited_message / channel_post
   *     "message_id": 42,
   *     "from": { "id": 10086, "username": "alice", ... },
   *     "chat": { "id": 10086, "type": "private" },
   *     "date": 1700000000,
   *     "text": "hello"                  // 或 photo/document/caption/...
   *   }
   * }
   * ```
   */
  parseIncomingMessage(body: unknown): IncomingMessage {
    if (!isObject(body)) {
      throw new Error("Telegram 消息体格式错误：根节点必须是对象")
    }

    const message =
      firstObject(body.message, body.edited_message, body.channel_post)
    if (!message) {
      throw new Error("Telegram 消息体格式错误：缺少 message/edited_message/channel_post")
    }

    const chat = isObject(message.chat) ? message.chat : null
    const chatId = chat && chat.id != null ? String(chat.id) : undefined

    const from = isObject(message.from) ? message.from : null
    const senderId = from && from.id != null ? String(from.id) : ""

    const messageId = message.message_id != null ? String(message.message_id) : ""
    const timestamp =
      typeof message.date === "number" && message.date > 0 ? message.date * 1000 : Date.now()

    const text =
      typeof message.text === "string"
        ? message.text
        : typeof message.caption === "string"
          ? message.caption
          : undefined

    return {
      channelType: "telegram",
      senderId,
      chatId,
      messageId,
      messageType: detectTelegramMessageType(message),
      text,
      timestamp,
      raw: body,
    }
  }

  /**
   * 构建 Bot API sendMessage 请求体。
   *
   * Telegram sendMessage 接受 `{chat_id, text, ...}`；opts.extras 可透传
   * parse_mode / reply_to_message_id / reply_markup 等官方参数。
   */
  buildSendPayload(target: string, body: string, opts?: SendOpts): unknown {
    return {
      chat_id: target,
      text: body,
      ...(opts?.extras ?? {}),
    }
  }
}

// ============================================================
// 内部辅助
// ============================================================

function isObject(v: unknown): v is Record<string, any> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

function firstObject(...values: unknown[]): Record<string, any> | null {
  for (const value of values) {
    if (isObject(value)) return value
  }
  return null
}

/**
 * 检测 Telegram 消息类型：按 Bot API Message 对象的内容字段判定。
 * 优先 text；媒体类取 caption 前的主字段名（photo/document/...）；
 * 无已知字段时归为 "unknown"。
 */
function detectTelegramMessageType(message: Record<string, any>): string {
  if (typeof message.text === "string") return "text"
  const CONTENT_KEYS = [
    "photo",
    "document",
    "audio",
    "video",
    "voice",
    "video_note",
    "sticker",
    "animation",
    "contact",
    "location",
    "venue",
    "poll",
    "dice",
  ] as const
  for (const key of CONTENT_KEYS) {
    if (message[key] != null) return key
  }
  return "unknown"
}
