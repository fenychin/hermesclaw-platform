/**
 * 企业微信 (WeCom) Channel Adapter —— 纯逻辑实现
 *
 * ## 凭据
 *
 * 构造函数注入 { corpId, corpSecret, agentId, token?, encodingAESKey? }：
 * - corpSecret 用于调用企微 API 拿 access_token（发送方向）
 * - token + encodingAESKey 用于「回调模式」的加密校验与解密
 *
 * ## 验签（fail-closed，正式部署前 2026-09 安全加固）
 *
 * 企微回调的防伪造完全依赖 msg_signature：
 *   1. URL 验证（echostr）：msg_signature = SHA1(sort([token, timestamp, nonce, echostr]).join(""))
 *   2. 普通事件：msg_signature = SHA1(sort([token, timestamp, nonce, msg]).join(""))
 *      （明文 JSON 协议下 msg 取原始请求体字符串）
 * 凡无法完成上述验签的请求一律拒绝（401），不再接受「仅头存在性」的宽松放行，
 * 防止攻击者伪造任意 senderId 冒充已绑定用户执行 /bind、/approve、/task。
 *
 * 加密回调（XML + AES-256-CBC，官方强制形态）暂未实现解密：带 Encrypt 字段的
 * 载荷直接拒绝。生产接入企业微信需在 M12+ 补齐 AES 解密（CLAUDE.md §11.x）。
 *
 * ## 为什么不 import ChannelConfigAdapter / GatewayClient
 *
 * 与 feishu.ts 同理：纯逻辑层，不调用 Gateway CLI。
 *
 * @module openclaw-adapter
 */

import { createHash, timingSafeEqual } from "node:crypto"
import { validateChannelMetadata } from "../../event-contracts"
import type { IncomingMessage, MessageChannel, SendOpts } from "./types"

export interface WecomCredentials {
  /** 企业 ID（Corp ID）。 */
  corpId: string
  /** 应用 Secret。 */
  corpSecret: string
  /** 应用 Agent ID。 */
  agentId: string
  /** 回调 Token（验签必需；缺失时 fail-closed 拒绝全部入站）。 */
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
   * 验证企微 webhook 请求（fail-closed）。
   *
   * 仅接受「带合法 msg_signature」的请求：
   * - URL 验证（echostr）：SHA1(sort([token, timestamp, nonce, echostr]))
   * - 普通事件：SHA1(sort([token, timestamp, nonce, rawBody]))
   *
   * token 缺失、timestamp/nonce 缺失、签名不匹配、加密载荷（未实现解密）
   * 均返回 false → 路由层 401。
   */
  verifyWebhook(headers: Record<string, string>, body: string): boolean {
    let parsed: unknown
    try {
      parsed = JSON.parse(body)
    } catch {
      // 不是 JSON → 可能是加密的 XML，加密模式暂未实现 → fail-closed
      return false
    }
    if (!isObject(parsed)) return false

    const token = this.creds.token
    if (!token) return false

    const ts = headers["timestamp"] ?? headers["Timestamp"] ?? ""
    const nonce = headers["nonce"] ?? headers["Nonce"] ?? ""
    const sigHeader = headers["msg_signature"] ?? headers["MsgSignature"] ?? ""
    if (!ts || !nonce || !sigHeader) return false
    const signature = sigHeader.toLowerCase()

    // URL 验证场景（企微是 GET，本协议中以 POST JSON + echostr 承载）
    if (typeof parsed.echostr === "string" && parsed.echostr.length > 0) {
      return safeEqualHex(wecomSignature(token, ts, nonce, parsed.echostr), signature)
    }

    // 加密场景（AES 解密未实现）→ fail-closed
    if ("Encrypt" in parsed || "encrypt" in parsed) {
      return false
    }

    // 普通事件：对原始请求体做签名比对
    return safeEqualHex(wecomSignature(token, ts, nonce, body), signature)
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

/** 企微签名：token/timestamp/nonce/msg 字典序排序后拼接并做 SHA1 */
function wecomSignature(token: string, timestamp: string, nonce: string, msg: string): string {
  const raw = [token, timestamp, nonce, msg].sort().join("")
  return createHash("sha1").update(raw, "utf8").digest("hex")
}

/** 十六进制签名常量时间比对（长度不等直接失败） */
function safeEqualHex(a: string, b: string): boolean {
  const ba = Buffer.from(a.toLowerCase(), "hex")
  const bb = Buffer.from(b.toLowerCase(), "hex")
  if (ba.length === 0 || ba.length !== bb.length) return false
  return timingSafeEqual(ba, bb)
}
