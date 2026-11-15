/**
 * 企业微信回调加解密（2026-11-11 补齐真实入站）
 *
 * 背景：企业微信「接收消息服务器」回调不是 JSON，而是
 * `msg_signature + timestamp + nonce + <Encrypt>` 的 **AES-256-CBC 加密 XML**；
 * URL 验证是 GET `echostr`（同样加密）。此前的 WecomChannelAdapter 只支持
 * 明文 JSON（仅便于单测），生产真实回调必然验签失败 → 渠道看似「已启用」但收不到消息。
 *
 * 本模块按企微官方协议实现：
 * - 签名：SHA1(sort(token, timestamp, nonce, encrypt))，十六进制小写
 * - AES：encodingAESKey 补 "=" 后 base64 解码为 32 字节；IV=key[0..16]；
 *   AES-256-CBC；PKCS#7 按 32 字节块填充
 * - 明文结构：16B random + 4B msgLen(BE) + msg + receiveId(corpId)
 *
 * 安全：所有失败一律抛 WecomCryptoError（调用方 fail-closed 401/400），
 * 不返回部分明文，不把 AESKey/密文写入日志。
 *
 * @module im/wecom-crypto
 */

import crypto from "crypto"

export class WecomCryptoError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "WecomCryptoError"
  }
}

/** 企微回调签名：token/timestamp/nonce/encrypt 字典序排序后拼接 SHA1 */
export function computeWecomSignature(input: {
  token: string
  timestamp: string
  nonce: string
  encrypt: string
}): string {
  const raw = [input.token, input.timestamp, input.nonce, input.encrypt]
    .sort()
    .join("")
  return crypto.createHash("sha1").update(raw, "utf8").digest("hex")
}

/** 常量时间比较（大小写不敏感，十六进制） */
export function safeEqualHex(a: string, b: string): boolean {
  const left = Buffer.from(a.toLowerCase(), "utf8")
  const right = Buffer.from(b.toLowerCase(), "utf8")
  if (left.length !== right.length) return false
  return crypto.timingSafeEqual(left, right)
}

/**
 * 解密企微 Encrypt / echostr。
 * 返回 message（XML 或 echostr 明文）与 receiveId（企微为 CorpID）。
 */
export function decryptWecomPayload(input: {
  encrypted: string
  encodingAESKey: string
  corpId?: string | null
}): { message: string; receiveId: string } {
  const aesKey = input.encodingAESKey?.trim()
  if (!aesKey || aesKey.length !== 43) {
    throw new WecomCryptoError("EncodingAESKey 必须为 43 位字符")
  }
  let key: Buffer
  try {
    key = Buffer.from(`${aesKey}=`, "base64")
  } catch {
    throw new WecomCryptoError("EncodingAESKey 不是合法 base64")
  }
  if (key.length !== 32) {
    throw new WecomCryptoError("EncodingAESKey 解码后不是 32 字节")
  }

  let cipherText: Buffer
  try {
    cipherText = Buffer.from(input.encrypted, "base64")
  } catch {
    throw new WecomCryptoError("Encrypt 不是合法 base64")
  }
  if (cipherText.length === 0 || cipherText.length % 32 !== 0) {
    throw new WecomCryptoError("Encrypt 长度不是 32 字节倍数")
  }

  const iv = key.subarray(0, 16)
  const decipher = crypto.createDecipheriv("aes-256-cbc", key, iv)
  decipher.setAutoPadding(false)
  let plain: Buffer
  try {
    plain = Buffer.concat([decipher.update(cipherText), decipher.final()])
  } catch {
    throw new WecomCryptoError("AES 解密失败（EncodingAESKey 不匹配或密文损坏）")
  }

  // PKCS#7（企微按 32 字节块填充）
  const pad = plain[plain.length - 1] ?? 0
  if (pad < 1 || pad > 32 || pad > plain.length) {
    throw new WecomCryptoError("AES 填充非法")
  }
  plain = plain.subarray(0, plain.length - pad)
  if (plain.length < 20) {
    throw new WecomCryptoError("解密后明文过短")
  }

  const msgLen = plain.readUInt32BE(16)
  if (msgLen < 0 || 20 + msgLen > plain.length) {
    throw new WecomCryptoError("解密后消息长度非法")
  }
  const message = plain.subarray(20, 20 + msgLen).toString("utf8")
  const receiveId = plain.subarray(20 + msgLen).toString("utf8")

  if (input.corpId && receiveId && receiveId !== input.corpId) {
    throw new WecomCryptoError("receiveId 与 CorpID 不匹配")
  }
  return { message, receiveId }
}

/** 提取 XML 标签（兼容 CDATA） */
export function extractWecomXmlTag(xml: string, tag: string): string | null {
  const re = new RegExp(
    `<${tag}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${tag}>`,
    "i",
  )
  const m = re.exec(xml)
  return m ? m[1].trim() : null
}

export interface WecomXmlMessage {
  toUserName: string | null
  fromUserName: string | null
  createTime: number | null
  msgType: string
  content: string
  msgId: string
  agentId: string | null
  event: string | null
}

/** 解析企微明文 XML 为归一化字段 */
export function parseWecomXmlMessage(xml: string): WecomXmlMessage {
  const createRaw = extractWecomXmlTag(xml, "CreateTime")
  const createTime = createRaw && /^\d+$/.test(createRaw) ? Number(createRaw) : null
  return {
    toUserName: extractWecomXmlTag(xml, "ToUserName"),
    fromUserName: extractWecomXmlTag(xml, "FromUserName"),
    createTime,
    msgType: extractWecomXmlTag(xml, "MsgType") ?? "unknown",
    content: extractWecomXmlTag(xml, "Content") ?? "",
    msgId: extractWecomXmlTag(xml, "MsgId") ?? "",
    agentId: extractWecomXmlTag(xml, "AgentID"),
    event: extractWecomXmlTag(xml, "Event"),
  }
}

/**
 * 把企微 XML 字段投影为 WecomChannelAdapter.parseIncomingMessage 接受的 JSON 形态，
 * 复用既有的解析/路由/回执链路（不新增第二套消息归一化逻辑）。
 */
export function buildWecomAdapterPayload(message: WecomXmlMessage): Record<string, unknown> {
  return {
    FromUserName: message.fromUserName ?? "",
    MsgId: message.msgId,
    MsgType: message.msgType,
    Content: message.content,
    CreateTime: message.createTime ?? Math.floor(Date.now() / 1000),
    AgentID: message.agentId ?? undefined,
  }
}
