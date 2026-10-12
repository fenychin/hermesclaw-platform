/**
 * Recipient Crypto — Stage 1 P1 PII 整改
 *
 * 三域归属：Hermes / Governance
 *
 * 目的：
 *   解决 P1 推送受阻的 PII 合规问题。
 *   原本 `InviteEmailOutbox.recipientEmail` 持久化规范化 email +
 *   `ApprovalCheckpoint.inputSnapshot.emailRecipients` 持久化原始 email 列表，
 *   违反"AuditLog 只存 email fingerprint"约束。
 *
 * 设计：
 *   - 原始 email 列表持久化为 AES-GCM 加密 blob（recipientEncrypted / batchEncrypted）
 *   - key 由 INVITE_RECIPIENT_KEY 环境变量派生（HASH_KEY 32 字节）
 *   - 暴露 decrypt 工具，仅在执行瞬时（sendEmail/dispatch）调用
 *   - 持久化层只保留：recipientFingerprint、recipientEncrypted、recipientBatchId
 *   - 任何 AuditLog / 跨实体追溯仅使用 fingerprint
 *
 * 安全保证：
 *   - 缺 KEY 时禁止写/读原始 email（写入前 throw，不静默降级）
 *   - decrypt 失败 throw，consumer 不标记 COMPLETED
 *   - 加密包含 IV（12 字节）+ authTag（16 字节）+ ciphertext
 *   - 数据格式：base64(IV || authTag || ciphertext)
 *
 * 不在本范围：
 *   - key rotation（使用单一 env 变量；轮换需手动迁移）
 *   - 加密邮件正文（邮件正文模板已不含 raw token）
 */

import crypto from "node:crypto"

const ALGO = "aes-256-gcm"
const IV_LENGTH = 12
const AUTH_TAG_LENGTH = 16

let _cachedKey: Buffer | null = null

function getEncryptionKey(): Buffer {
  if (_cachedKey) return _cachedKey

  const raw = process.env.INVITE_RECIPIENT_KEY
  if (!raw) {
    throw new Error(
      "INVITE_RECIPIENT_KEY 未配置；无法解密原始 email。PII 保护不允许静默降级。",
    )
  }

  // 接受 hex (64 字符) 或 base64 (44 字符) 或任意长度 raw (sha256 派生 32 字节)
  let key: Buffer
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    key = Buffer.from(raw, "hex")
  } else if (raw.length >= 32) {
    key = crypto.createHash("sha256").update(raw).digest()
  } else {
    throw new Error(
      "INVITE_RECIPIENT_KEY 至少需要 32 字节（建议 hex 64 字符或 base64 44 字符）",
    )
  }

  if (key.length !== 32) {
    throw new Error(
      `INVITE_RECIPIENT_KEY 派生后必须为 32 字节；当前 ${key.length} 字节`,
    )
  }

  _cachedKey = key
  return key
}

/**
 * 重置 key 缓存（仅供测试或 key rotation 流程使用）。
 */
export function resetRecipientCryptoCache(): void {
  _cachedKey = null
}

/**
 * 加密单个 email 字符串。
 * 输出：base64(IV || authTag || ciphertext)
 */
export function encryptRecipient(email: string): string {
  const key = getEncryptionKey()
  const iv = crypto.randomBytes(IV_LENGTH)
  const cipher = crypto.createCipheriv(ALGO, key, iv)
  const ciphertext = Buffer.concat([
    cipher.update(email, "utf8"),
    cipher.final(),
  ])
  const authTag = cipher.getAuthTag()

  return Buffer.concat([iv, authTag, ciphertext]).toString("base64")
}

/**
 * 解密单个 email 字符串。
 * 失败时 throw（不可静默）。
 */
export function decryptRecipient(encrypted: string): string {
  const key = getEncryptionKey()
  const buf = Buffer.from(encrypted, "base64")

  if (buf.length < IV_LENGTH + AUTH_TAG_LENGTH) {
    throw new Error(
      `recipient encrypted blob 长度不足: ${buf.length} 字节`,
    )
  }

  const iv = buf.subarray(0, IV_LENGTH)
  const authTag = buf.subarray(IV_LENGTH, IV_LENGTH + AUTH_TAG_LENGTH)
  const ciphertext = buf.subarray(IV_LENGTH + AUTH_TAG_LENGTH)

  const decipher = crypto.createDecipheriv(ALGO, key, iv)
  decipher.setAuthTag(authTag)

  try {
    const plaintext = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ])
    return plaintext.toString("utf8")
  } catch (err) {
    throw new Error(
      `recipient decrypt failed (auth tag mismatch 或 数据被篡改): ${
        (err as Error).message
      }`,
    )
  }
}

/**
 * 加密 email 列表。输出 JSON 字符串（便于存 Prisma String）。
 */
export function encryptRecipientBatch(emails: string[]): string {
  const items = emails.map(encryptRecipient)
  return JSON.stringify({ v: 1, items })
}

/**
 * 解密 email 列表。
 */
export function decryptRecipientBatch(encrypted: string): string[] {
  const parsed = JSON.parse(encrypted) as { v: number; items: string[] }
  if (parsed.v !== 1) {
    throw new Error(`Unsupported recipient batch version: ${parsed.v}`)
  }
  return parsed.items.map(decryptRecipient)
}

/**
 * 检查环境是否配置了加密 key（用于启动时诊断）。
 */
export function isRecipientCryptoConfigured(): boolean {
  try {
    getEncryptionKey()
    return true
  } catch {
    return false
  }
}