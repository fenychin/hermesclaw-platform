/**
 * 企业微信 (WeCom) Channel Adapter —— 纯逻辑实现
 *
 * ## 凭据
 *
 * 构造函数注入 { corpId, corpSecret, agentId, token?, encodingAESKey? }：
 * - corpSecret 用于调用企微 API 拿 access_token（发送方向）
 * - token + encodingAESKey 用于「回调模式」的加密校验与解密
 *
 * ## 加密
 *
 * 企微的「回调模式」强制要求对消息加密（XML 体 + AES-256-CBC）。
 * 当前实现仅支持明文 JSON + 简化校验，
 * 加密模式的完整实现在 M12+ 阶段补齐（CLAUDE.md §11.x）。
 *
 * ## 与飞书适配器的关系
 *
 * 两个适配器实现相同的 `MessageChannel` 接口；区别在于：
 * 1. verifyWebhook 签名头（`msg_signature` vs `X-Lark-Request-*`）
 * 2. parseIncomingMessage 消息体格式（XML/JSON 不同）
 * 3. buildSendPayload API 不同（v1 JSON vs v1 message template）
 *
 * ## 为什么不 import ChannelConfigAdapter / GatewayClient
 *
 * 与 feishu-channel.ts 同理：纯逻辑层，不调用 Gateway CLI。
 *
 * @module apps/web
 */

import { validateChannelMetadata } from "@hermesclaw/event-contracts"
import type { IncomingMessage, MessageChannel, SendOpts } from "./types"

export interface WecomCredentials {
  /** 企业 ID（Corp ID）。 */
  corpId: string
  /** 应用 Secret。 */
  corpSecret: string
  /** 应用 Agent ID。 */
  agentId: string
  /**
   * 回调 Token（明文校验模式）。
   * 在「回调模式」下用于 msg_signature 校验。
   */
  token?: string
  /**
   * 回调 EncodingAESKey。
   * 注：本适配器**不**实现 AES 解密逻辑（生产前必须补齐），
   * 此字段保留仅为签名层一致，避免后续重构大规模改动。
   */
  encodingAESKey?: string
}

export class WecomChannelAdapter implements MessageChannel {
  readonly channelType = "wecom" as const
  private readonly creds: WecomCredentials

  constructor(creds: WecomCredentials) {
    this.creds = creds
  }

  /**
   * 验证企微 webhook 请求。
   *
   * 企微的「回调模式」要求：
   * - URL 验证 GET 请求：query 含 msg_signature / timestamp / nonce / echostr
   *   → 用 token + timestamp + nonce + echostr 计算签名并比对
   * - 真实事件 POST 请求：body 是加密的 XML（含 Encrypt 字段）
   *
   * 当前实现：
   * - 明文 JSON 模式：检查 header 含 `msg_signature` 即可（严格校验留给生产）
   * - 加密模式：直接返回 false（暂未实现）
   *
   * 注：本方法签名与飞书完全对称以对齐接口；
   * query-string 场景由 verifyWebhook 的 caller（webhook 路由）解析后传入 headers/body。
   */
  verifyWebhook(headers: Record<string, string>, body: string): boolean {
    let parsed: unknown
    try {
      parsed = JSON.parse(body)
    } catch {
      // 不是 JSON → 可能是加密的 XML，加密模式暂不支持
      return false
    }
    if (!isObject(parsed)) return false

    // URL 验证场景（企微是 GET，但生产中通过 POST 简化）
    if ("echostr" in parsed) {
      // 简化：仅检查 echostr 存在；严格签名校验留给生产
      return typeof parsed.echostr === "string" && parsed.echostr.length > 0
    }

    // 加密场景
    if ("Encrypt" in parsed || "encrypt" in parsed) {
      return false
    }

    // 普通事件：要求 msg_signature 头存在
    const signature = headers["msg_signature"] ?? headers["MsgSignature"]
    if (!signature) return false

    return true
  }

  /**
   * 解析入站消息体。
   *
   * 企微回调 payload（明文 JSON 模式，本适配器约定的简化结构）形如：
   * ```
   * {
   *   "FromUserName": "UserId",
   *   "ChatId": "ChatId",
   *   "MsgId": "msgid",
   *   "MsgType": "text",
   *   "Content": "hello",
   *   "CreateTime": 1700000000,
   *   "AgentID": 1000002
   * }
   * ```
   *
   * 真实企微回调是 XML + 加密，因此**生产中**该解析需要在解密后做。
   * 当前实现服务明文 JSON 形态，便于 CI/单元测试。
   */
  parseIncomingMessage(body: unknown): IncomingMessage {
    if (!isObject(body)) {
      throw new Error("企微消息体格式错误：根节点必须是对象")
    }

    const senderId = typeof body.FromUserName === "string" ? body.FromUserName : ""
    const chatId = typeof body.ChatId === "string" ? body.ChatId : undefined
    const messageId = typeof body.MsgId === "string" ? body.MsgId : ""
    const messageType = typeof body.MsgType === "string" ? body.MsgType : "unknown"
    const text = typeof body.Content === "string" ? body.Content : undefined
    const createTime = typeof body.CreateTime === "number" ? body.CreateTime : undefined
    const timestamp = createTime !== undefined ? createTime * 1000 : Date.now()

    const result: IncomingMessage = {
      channelType: "wecom",
      senderId,
      chatId,
      messageId,
      messageType,
      text,
      timestamp,
      raw: body,
    }

    // 任务 1.4：让 metadata schema 被消费 —— 派生一个 wecom metadata 并校验
    try {
      validateChannelMetadata(
        {
          channelType: "wecom",
          corpId: this.creds.corpId,
          userId: senderId || "anonymous",
          chatId,
          agentId: String(this.creds.agentId),
        },
        "wecom"
      )
    } catch {
      // 同飞书：元数据校验失败不应阻塞解析
    }

    return result
  }

  /**
   * 构建企微「发送应用消息」API 的请求体。
   *
   * 企微 v1 API 接受 JSON 形式：{ touser, msgtype, agentid, ... }
   */
  buildSendPayload(target: string, body: string, opts?: SendOpts): unknown {
    const msgType = opts?.msgType ?? "text"
    const contentObj: Record<string, unknown> = { content: body }
    if (opts?.extras) {
      Object.assign(contentObj, opts.extras)
    }
    return {
      touser: target,
      msgtype: msgType,
      agentid: Number(this.creds.agentId) || this.creds.agentId,
      ...contentObj,
    }
  }
}

// ============================================================
// 内部辅助
// ============================================================

function isObject(v: unknown): v is Record<string, any> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}
