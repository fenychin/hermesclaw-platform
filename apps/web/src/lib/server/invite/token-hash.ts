/**
 * Token Hash 工具（Stage 2 P0）
 *
 * 三域归属：Hermes Control Kernel
 *
 * 安全约束：
 *   - rawToken 不入日志、不入 AuditLog、不入 DB
 *   - DB 仅存 tokenHash = sha256(rawToken)
 *   - 比较必须用 timingSafeEqual 防计时攻击
 */

import crypto from "node:crypto"

export const RAW_TOKEN_BYTE_LENGTH = 32
export const RAW_TOKEN_ENCODING: BufferEncoding = "base64url"

/**
 * 生成新 raw token：以 RAW_TOKEN_BYTE_LENGTH 字节随机源 → base64url 编码
 * 输出字符串长度 ≈ ceil(32 * 4 / 3) = 43 字符；至少 20 字符（满足 Zod schema min(20)）
 */
export function generateRawToken(): string {
  return crypto.randomBytes(RAW_TOKEN_BYTE_LENGTH).toString(RAW_TOKEN_ENCODING)
}

/**
 * 计算 token 哈希：sha256(rawToken) → hex
 */
export function hashToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken, "utf8").digest("hex")
}

/**
 * 安全比较两个 token 哈希：使用 timingSafeEqual 防侧信道
 * 输入长度必须一致；不同时直接返回 false
 */
export function safeEqualTokenHash(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false
  if (a.length !== b.length) return false
  try {
    return crypto.timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"))
  } catch {
    return false
  }
}

/**
 * 计算 email 指纹：sha256(normalizeEmail(email)) → hex
 * 与 event-contracts normalizeEmail 严格一致（trim + toLowerCase）。
 */
export function fingerprintEmail(email: string): string {
  const normalized = email.trim().toLowerCase()
  return crypto.createHash("sha256").update(normalized, "utf8").digest("hex")
}