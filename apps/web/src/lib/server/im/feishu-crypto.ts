/**
 * 飞书加密事件解密（2026-11-11）
 *
 * 飞书事件订阅可选「加密模式」：body 为 `{ "encrypt": "base64..." }`，
 * X-Lark-Signature 用 Encrypt Key 做 HMAC（适配器已验签），但适配器只解析明文
 * event —— 不解密会把加密事件直接判为格式错误，表现为「飞书已启用但收不到消息」。
 *
 * 协议：AES-256-CBC，key = SHA256(encryptKey)，IV = 密文前 16 字节，
 * 密文 = base64 解码后第 17 字节起，PKCS#7 填充。
 *
 * @module im/feishu-crypto
 */

import crypto from "crypto"

export class FeishuCryptoError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "FeishuCryptoError"
  }
}

export function decryptFeishuEvent(encrypt: string, encryptKey: string): unknown {
  if (!encryptKey) throw new FeishuCryptoError("缺少 Encrypt Key")
  let payload: Buffer
  try {
    payload = Buffer.from(encrypt, "base64")
  } catch {
    throw new FeishuCryptoError("encrypt 不是合法 base64")
  }
  if (payload.length <= 16) throw new FeishuCryptoError("加密事件长度过短")

  const key = crypto.createHash("sha256").update(encryptKey, "utf8").digest()
  const iv = payload.subarray(0, 16)
  const cipherText = payload.subarray(16)
  let plain: Buffer
  try {
    const decipher = crypto.createDecipheriv("aes-256-cbc", key, iv)
    plain = Buffer.concat([decipher.update(cipherText), decipher.final()])
  } catch {
    throw new FeishuCryptoError("飞书加密事件解密失败（Encrypt Key 不匹配或密文损坏）")
  }
  try {
    return JSON.parse(plain.toString("utf8")) as unknown
  } catch {
    throw new FeishuCryptoError("飞书加密事件明文不是合法 JSON")
  }
}
