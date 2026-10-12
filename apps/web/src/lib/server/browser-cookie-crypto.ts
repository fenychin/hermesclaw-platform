/**
 * Browser Profile Cookie 加解密（AES-256-GCM）
 *
 * 三域边界：本模块属 apps/web 集成层基础设施，
 * 供 browser/profiles/route.ts 等需要持久化用户 cookie 的路由使用。
 *
 * 关键安全属性：
 * - Key 派生：sha256(`profile-${workspaceId}-${ownerUserId}`) → 32-byte AES-256 key
 * - IV：每次加密随机生成 12-byte IV（永不重用）
 * - 完整性：AES-GCM authTag 自动校验，密文被篡改时解密必然抛错
 * - 用户隔离：不同 ownerUserId 派生出不同的 key，
 *   同 workspace 下跨用户解密必然失败（用户级 cookie 隔离）
 *
 * 输出格式：base64(IV(12) || authTag(16) || ciphertext(N))
 * 总长度 = 28 + N 字节（base64 编码后约 ceil((28+N) * 4 / 3) 字符）
 *
 * 向后兼容：
 * - 旧密文（v3.44 之前）仅用 workspaceId 派生 key（无 ownerUserId）
 * - 解密时先尝试当前用户 key，失败后回退旧 key
 * - 新密文全部使用当前用户 key 加密
 */
import crypto from "crypto"

const ALGORITHM = "aes-256-gcm"
const IV_LENGTH = 12 // GCM 推荐 12 字节
const AUTH_TAG_LENGTH = 16
const KEY_LENGTH = 32 // SHA-256 输出 32 字节

/**
 * 派生用户级 AES-256 key（v3.44+ 默认）。
 * 注意：`profile-` 前缀作为命名空间，未来若出现其他用途的密钥派生
 * 必须使用不同的前缀避免共用同一 key。
 */
export function deriveWorkspaceKey(workspaceId: string, ownerUserId: string): Buffer {
  return crypto.createHash("sha256").update(`profile-${workspaceId}-${ownerUserId}`).digest()
}

/**
 * 派生旧 key（仅 workspaceId，无 ownerUserId）。
 * 用于解密 v3.44 之前的存量密文。新密文一律使用 deriveWorkspaceKey。
 */
function deriveLegacyKey(workspaceId: string): Buffer {
  return crypto.createHash("sha256").update(`profile-${workspaceId}`).digest()
}

/** 内部解密实现（调用方不应直接使用，通过 decryptCookies 统一入口） */
function decryptWithKey(ciphertextB64: string, key: Buffer): string {
  const buf = Buffer.from(ciphertextB64, "base64")
  if (buf.length < IV_LENGTH + AUTH_TAG_LENGTH) {
    throw new Error("ciphertext too short")
  }
  const iv = buf.subarray(0, IV_LENGTH)
  const tag = buf.subarray(IV_LENGTH, IV_LENGTH + AUTH_TAG_LENGTH)
  const enc = buf.subarray(IV_LENGTH + AUTH_TAG_LENGTH)
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8")
}

/**
 * 加密 cookie 字符串。返回 base64 编码的复合密文。
 */
export function encryptCookies(plaintext: string, workspaceId: string, ownerUserId: string): string {
  const key = deriveWorkspaceKey(workspaceId, ownerUserId)
  const iv = crypto.randomBytes(IV_LENGTH)
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv)
  const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([iv, tag, enc]).toString("base64")
}

/**
 * 解密 cookie 字符串。
 *
 * 解密策略：
 *   1. 先尝试当前用户 key（workspaceId + ownerUserId）
 *   2. 失败后回退旧 key（仅 workspaceId）— 兼容 v3.44 之前的存量密文
 *
 * 失败场景（抛错）：
 * - 密文长度不足 28 字节（IV + authTag）
 * - authTag 校验失败（密文被篡改）
 * - 用户不匹配（跨用户解密）
 * - base64 格式错误
 */
export function decryptCookies(ciphertextB64: string, workspaceId: string, ownerUserId: string): string {
  // 第一尝试：当前用户 key
  try {
    return decryptWithKey(ciphertextB64, deriveWorkspaceKey(workspaceId, ownerUserId))
  } catch {
    // 回退：尝试旧 key（仅 workspaceId），兼容存量密文
  }
  return decryptWithKey(ciphertextB64, deriveLegacyKey(workspaceId))
}

export const COOKIE_CRYPTO_META = {
  algorithm: ALGORITHM,
  ivLength: IV_LENGTH,
  authTagLength: AUTH_TAG_LENGTH,
  keyLength: KEY_LENGTH,
  /** 总固定头部长度 = IV + authTag */
  headerLength: IV_LENGTH + AUTH_TAG_LENGTH,
} as const
