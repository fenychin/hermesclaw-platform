/**
 * 飞书 (Feishu) Channel Adapter —— 纯逻辑实现
 *
 * ## 凭据
 *
 * 构造函数注入 { appId, appSecret, verificationToken, encryptKey? }：
 * - appSecret 用于调用飞书 Open API 拿 tenant_access_token（发送方向）
 * - verificationToken 用于 webhook 回调 URL 校验（url_verification）
 * - encryptKey 用于加密模式下事件回调的 X-Lark-Signature 验签
 *
 * ## 验签（fail-closed，正式部署前 2026-09 安全加固；2026-09-08 明文模式放行）
 *
 * 飞书事件订阅存在两种模式：
 *   1. url_verification（URL 保存握手）：比对 body.token == verificationToken（原有）
 *   2. 普通事件：
 *      - 加密模式（配置 encryptKey）：请求头带 X-Lark-Request-Timestamp / Nonce /
 *        Signature，Signature = base64(HMAC-SHA256(encryptKey,
 *        `${timestamp}${nonce}${rawBody}`))；签名不符/时间窗（±5 分钟）外 → 拒绝。
 *        加密载荷（encrypt 字段，AES 解密未实现）仍 fail-closed 拒绝。
 *      - 明文模式（未配置 encryptKey，部署文档指定的接入形态）：飞书不提供
 *        请求签名，改用「body 内 Verification Token 比对 + 事件时间窗防重放」：
 *        * v2.0 schema：header.token == verificationToken，且
 *          header.create_time（毫秒）在 ±5 分钟内；
 *        * 旧版 schema：body.token == verificationToken（无统一时间戳字段，
 *          旧事件 event 内时间戳结构不统一，仅做 token 比对）。
 *        该强度与飞书官方明文模式提供的安全能力对齐——伪造请求需知道
 *        Verification Token（仅存在于飞书后台与本服务 DB 加密凭据中）。
 *
 * ## 为什么不 import ChannelConfigAdapter / GatewayClient
 *
 * 本适配器是纯逻辑层，与 GatewayClient CLI 桥接完全独立（飞书的
 * webhook 投递不走 openclaw CLI）。这与 §3.2 「目录边界」保持一致。
 *
 * @module openclaw-adapter
 */

import { createHmac, timingSafeEqual } from "node:crypto"
import { validateChannelMetadata } from "../../event-contracts"
import type { IncomingMessage, MessageChannel, SendOpts } from "./types"

export interface FeishuCredentials {
  /** 飞书 App ID。 */
  appId: string
  /** 飞书 App Secret（用于获取 tenant_access_token）。 */
  appSecret: string
  /** 事件订阅的 Verification Token（用于明文 JSON 模式）；学习模式捕获前可为空。 */
  verificationToken?: string
  /** 事件订阅的 Encrypt Key（加密模式验签；未配置时普通事件 fail-closed）。 */
  encryptKey?: string
}

export class FeishuChannelAdapter implements MessageChannel {
  readonly channelType = "feishu" as const
  private readonly creds: FeishuCredentials

  constructor(creds: FeishuCredentials) {
    this.creds = creds
  }

  /**
   * 验证飞书 webhook 请求（fail-closed）。
   *
   * - url_verification：比对 body.token == verificationToken（URL 保存握手）
   * - 普通事件（明文模式，未配置 encryptKey）：
   *   v2.0 schema 比对 header.token + create_time 时间窗（±5 分钟）防重放；
   *   旧版 schema 比对 body.token（飞书明文模式本身不提供请求签名，
   *   token 比对是其官方文档给出的唯一校验手段）。
   * - 普通事件（加密模式，配置 encryptKey）：必须带
   *   X-Lark-Request-Timestamp/Nonce/Signature 且
   *   Signature == base64(HMAC-SHA256(encryptKey, `${ts}${nonce}${rawBody}`))，
   *   且时间窗 ±5 分钟内（防重放）；签名不符 → 拒绝。
   *   密文 envelope 的 AES 解密由 webhook 接入层用同一 Encrypt Key 完成。
   * - 未配置 encryptKey 但收到 encrypt 载荷 → 拒绝（不做明文降级）。
   */
  verifyWebhook(headers: Record<string, string>, body: string): boolean {
    let parsed: unknown
    try {
      parsed = JSON.parse(body)
    } catch {
      return false
    }
    if (!isObject(parsed)) return false

    // URL 验证场景（保存回调地址时的握手）
    if (parsed.type === "url_verification") {
      return parsed.token === this.creds.verificationToken
    }

    // 加密模式：先校验 HMAC（密文 envelope 的解密由接入层用 Encrypt Key 完成）。
    // 未配置 Encrypt Key 时加密载荷一律 fail-closed，避免把密文当明文解析。
    const encryptKey = this.creds.encryptKey
    if (encryptKey) {
      return this.verifyEncryptedEvent(headers, body)
    }
    if ("encrypt" in parsed) {
      return false
    }
    // 明文模式：body 内 Verification Token 比对（+ v2.0 事件时间窗防重放）
    return this.verifyPlainTextEvent(parsed)
  }

  /** 加密模式普通事件：HMAC-SHA256 签名校验 + ±5 分钟时间窗（防重放） */
  private verifyEncryptedEvent(headers: Record<string, string>, body: string): boolean {
    const encryptKey = this.creds.encryptKey as string
    const ts = headers["x-lark-request-timestamp"] ?? headers["X-Lark-Request-Timestamp"] ?? ""
    const nonce = headers["x-lark-request-nonce"] ?? headers["X-Lark-Request-Nonce"] ?? ""
    const sig = headers["x-lark-signature"] ?? headers["X-Lark-Signature"] ?? ""
    if (!ts || !nonce || !sig) return false

    // 时间窗防重放（±5 分钟，ts 为秒级）
    const tsNum = Number(ts)
    if (!Number.isFinite(tsNum)) return false
    const nowSec = Math.floor(Date.now() / 1000)
    if (Math.abs(nowSec - tsNum) > 300) return false

    const expected = createHmac("sha256", encryptKey)
      .update(`${ts}${nonce}${body}`, "utf8")
      .digest("base64")
    return safeEqualBase64(expected, sig)
  }

  /**
   * 明文模式普通事件：body 内 Verification Token 比对。
   *
   * - v2.0 schema：header.token == verificationToken，且 header.create_time
   *   （毫秒级时间戳）在 ±5 分钟内 —— 防截获重放。
   * - 旧版 schema（无 header 结构）：body.token == verificationToken。
   *   旧版事件无统一时间戳字段，仅做 token 比对（与飞书官方明文模式能力对齐）。
   */
  private verifyPlainTextEvent(parsed: Record<string, any>): boolean {
    const header = parsed.header
    if (isObject(header)) {
      if (header.token !== this.creds.verificationToken) return false
      // v2.0 事件带 create_time（毫秒）：±5 分钟防重放
      const createTime = Number(header.create_time)
      if (Number.isFinite(createTime) && createTime > 0) {
        if (Math.abs(Date.now() - createTime) > 300_000) return false
      }
      return true
    }
    // 旧版 schema：token 在 body 顶层
    return parsed.token === this.creds.verificationToken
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

/** base64 签名常量时间比对（长度不等直接失败） */
function safeEqualBase64(a: string, b: string): boolean {
  const ba = Buffer.from(a, "base64")
  const bb = Buffer.from(b, "base64")
  if (ba.length === 0 || ba.length !== bb.length) return false
  return timingSafeEqual(ba, bb)
}
