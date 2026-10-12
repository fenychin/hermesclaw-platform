/**
 * Discord Channel Adapter —— 纯逻辑实现
 *
 * ## 定位（P4-4）
 *
 * 与 feishu/wecom/telegram 同构的「Hermes 直连」模式，但入站采用
 * **Interactions Endpoint**（Discord 官方 webhook 形态），而非 Bot Gateway WS：
 * - 入站：Developer Portal 配置 Interactions Endpoint URL → Discord Ed25519
 *   签名 POST → 本适配器验签 + 解析（无丢帧风险，无常驻进程，复用 im-router 全链路）
 * - 出站：Hermes 经 Bot REST API POST /channels/{id}/messages 直发
 *   （apps/web im/outbound.ts sendDiscordText）
 * - 不经 OpenClaw Gateway：gateway session.message 是 dropIfSlow 的 transcript
 *   旁观流，且 Discord 普通聊天消息只走 Gateway，Interactions 仅推送斜杠命令 ——
 *   命令式交互（/bind /task /ask）恰好完整覆盖 MVP 的绑定与对话闭环
 *
 * ## 斜杠命令 → 文本命令协议（im-router 零改动）
 *
 * Interaction payload 的命令是结构化的（data.name + data.options），
 * 解析后投影为 im-router 既有文本命令协议：
 * - /bind code:<code>       → "/bind <code>"（6 位数字，BIND_COMMAND_RE 匹配）
 * - /help                   → "/help"
 * - /task text:<text>       → "/task <text>"
 * - /approve checkpoint_id  → "/approve <id>"
 * - /reject checkpoint_id   → "/reject <id>"
 * - /ask text:<text>        → "<text>"（去前缀，走 chat_routed 对话链路）
 * - 未知命令                → "/<name> <joined options>"（im-router 默认按对话处理）
 *
 * ## PING 握手
 *
 * Endpoint URL 保存时 Discord 发送 type=1 PING，要求响应 { type: 1 }。
 * 本适配器将其归一化为 messageType="url_verification"，由 webhook 路由
 * 按 discord 渠道返回 { type: 1 }（与飞书 challenge 特判同点位）。
 *
 * ## 验签（Ed25519，零依赖）
 *
 * Discord 约定：X-Signature-Ed25519（64 字节签名的 hex）+ X-Signature-Timestamp，
 * 签名数据 = timestamp + rawBody，公钥 = Developer Portal 的 Ed25519 Public Key（hex）。
 * 使用 Node 原生 crypto.verify（Node 18.4+ 支持 Ed25519），32 字节裸公钥按
 * RFC 8410 SPKI DER 封装后构造 KeyObject，无需第三方依赖。
 *
 * @module openclaw-adapter
 */

import { createPublicKey, verify as cryptoVerify } from "crypto"
import type { IncomingMessage, MessageChannel, SendOpts } from "./types"

export interface DiscordCredentials {
  /** Bot Token（Bot REST 出站使用）。 */
  botToken: string
  /** Developer Portal 签发的 Ed25519 Public Key（64 hex 字符），验签必需。 */
  publicKey: string
  /** Application ID（可选，配置后校验 interaction.application_id 防串用）。 */
  applicationId?: string
}

// RFC 8410：Ed25519 裸公钥（32 字节）→ SubjectPublicKeyInfo DER 的固定前缀
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex")

export class DiscordChannelAdapter implements MessageChannel {
  readonly channelType = "discord" as const
  private readonly creds: DiscordCredentials

  constructor(creds: DiscordCredentials) {
    this.creds = creds
  }

  /**
   * 验证 Discord Interactions webhook 请求（Ed25519 detached 签名）。
   *
   * - 缺签名/时间戳头 → 直接拒绝（Discord 正常请求必带）
   * - 公钥非法或签名不匹配 → 拒绝（crypto 异常吞掉转 false）
   */
  verifyWebhook(headers: Record<string, string>, body: string): boolean {
    // route.ts 统一将 headers 键转为小写
    const signatureHex =
      headers["x-signature-ed25519"] ?? headers["X-Signature-Ed25519"] ?? ""
    const timestamp = headers["x-signature-timestamp"] ?? headers["X-Signature-Timestamp"] ?? ""
    if (!signatureHex || !timestamp) return false
    return verifyDiscordSignature(this.creds.publicKey, timestamp, body, signatureHex)
  }

  /**
   * 解析 Discord Interaction 为归一化 IncomingMessage。
   *
   * Interaction 结构（API v10，节选）：
   * ```
   * {
   *   "id": "interaction_id",
   *   "application_id": "...",
   *   "type": 2,                          // 1=PING 2=APPLICATION_COMMAND
   *   "channel_id": "1234567890",         // 回复目标（guild 频道或 DM 频道）
   *   "data": {
   *     "name": "bind",
   *     "options": [{ "name": "code", "type": 3, "value": "123456" }]
   *   },
   *   "member": { "user": { "id": "...", "username": "alice" } },  // guild 内
   *   "user":    { "id": "...", "username": "alice" }              // DM 内
   * }
   * ```
   */
  parseIncomingMessage(body: unknown): IncomingMessage {
    if (!isObject(body)) {
      throw new Error("Discord 消息体格式错误：根节点必须是对象")
    }

    // 可选 application_id 校验：防止凭据被跨应用复用
    if (
      this.creds.applicationId &&
      String(body.application_id ?? "") !== this.creds.applicationId
    ) {
      throw new Error("Discord application_id 不匹配")
    }

    // PING 握手：Endpoint URL 验证，route.ts 按 discord 渠道响应 { type: 1 }
    if (body.type === 1) {
      return {
        channelType: "discord",
        senderId: "",
        chatId: body.channel_id != null ? String(body.channel_id) : undefined,
        messageId: body.id != null ? String(body.id) : "",
        messageType: "url_verification",
        text: "",
        timestamp: Date.now(),
        raw: body,
      }
    }

    if (body.type !== 2) {
      throw new Error(
        `不支持的 Discord Interaction type: ${String(body.type)}（MVP 仅处理 PING=1 / 应用命令=2）`
      )
    }

    const data = isObject(body.data) ? body.data : null
    const commandName = data && typeof data.name === "string" ? data.name : ""

    const user = resolveInteractionUser(body)
    return {
      channelType: "discord",
      senderId: user && user.id != null ? String(user.id) : "",
      chatId: body.channel_id != null ? String(body.channel_id) : undefined,
      messageId: body.id != null ? String(body.id) : "",
      messageType: "text",
      text: projectCommandToText(commandName, data),
      timestamp: Date.now(),
      raw: body,
    }
  }

  /**
   * 构建 Bot REST 创建消息请求体。
   *
   * POST /channels/{channel_id}/messages 接受 `{content, ...}`；
   * opts.extras 可透传 embeds / components / tts 等官方参数。
   */
  buildSendPayload(target: string, body: string, opts?: SendOpts): unknown {
    return {
      content: body,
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

/**
 * Ed25519 detached 验签：data = timestamp + body。
 * 公钥/签名均为 hex；非法输入与 crypto 异常统一返回 false。
 */
function verifyDiscordSignature(
  publicKeyHex: string,
  timestamp: string,
  body: string,
  signatureHex: string
): boolean {
  try {
    const keyBytes = Buffer.from(publicKeyHex.trim(), "hex")
    if (keyBytes.length !== 32) return false
    const signature = Buffer.from(signatureHex.trim(), "hex")
    if (signature.length !== 64) return false
    const key = createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, keyBytes]),
      format: "der",
      type: "spki",
    })
    const data = Buffer.concat([Buffer.from(timestamp, "utf8"), Buffer.from(body, "utf8")])
    // Ed25519 为 OneShot 算法，algorithm 参数传 null
    return cryptoVerify(null, data, key, signature)
  } catch {
    return false
  }
}

/**
 * 提取交互发起者：guild 内为 member.user，DM 内为顶层 user。
 * 返回 null 表示无法确定（上游路由守卫会按空 senderId 跳过）。
 */
function resolveInteractionUser(
  body: Record<string, any>
): Record<string, any> | null {
  const member = isObject(body.member) ? body.member : null
  if (member && isObject(member.user)) return member.user
  if (isObject(body.user)) return body.user
  return null
}

/**
 * 将结构化斜杠命令投影为 im-router 文本命令协议。
 * 顶层 options 扁平化为 name→value 映射；未知命令原样透出（/<name> ...），
 * 由 im-router 默认分支按普通对话处理（agent 会对文本作出回应）。
 */
function projectCommandToText(
  commandName: string,
  data: Record<string, any> | null
): string {
  const options: Record<string, string> = {}
  if (data && Array.isArray(data.options)) {
    for (const opt of data.options) {
      if (isObject(opt) && typeof opt.name === "string" && opt.value != null) {
        options[opt.name] = String(opt.value)
      }
    }
  }

  switch (commandName) {
    case "bind": {
      const code = options.code ?? Object.values(options)[0] ?? ""
      return `/bind ${code}`.trim()
    }
    case "help":
      return "/help"
    case "task": {
      const text = options.text ?? Object.values(options)[0] ?? ""
      return `/task ${text}`.trim()
    }
    case "approve": {
      const id = options.checkpoint_id ?? options.id ?? Object.values(options)[0] ?? ""
      return `/approve ${id}`.trim()
    }
    case "reject": {
      const id = options.checkpoint_id ?? options.id ?? Object.values(options)[0] ?? ""
      return `/reject ${id}`.trim()
    }
    // /ask：对话入口，去前缀后作为普通文本走 chat_routed
    case "ask": {
      const text = options.text ?? Object.values(options)[0] ?? ""
      return text.trim()
    }
    default:
      break
  }

  if (!commandName) return ""
  const joined = Object.values(options).join(" ")
  return `/${commandName}${joined ? ` ${joined}` : ""}`
}
