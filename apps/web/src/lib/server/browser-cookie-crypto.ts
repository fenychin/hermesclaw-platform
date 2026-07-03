/**
 * Browser Profile Cookie 加解密（AES-256-GCM）
 *
 * 三域边界：本模块属 apps/web 集成层基础设施，
 * 供 browser/profiles/route.ts 等需要持久化用户 cookie 的路由使用。
 *
 * 关键安全属性：
 * - Key 派生：sha256(`profile-${workspaceId}`) → 32-byte AES-256 key
 * - IV：每次加密随机生成 12-byte IV（永不重用）
 * - 完整性：AES-GCM authTag 自动校验，密文被篡改时解密必然抛错
 * - Workspace 隔离：不同 workspaceId 派生出不同的 key，
 *   跨 workspace 解密必然失败（保证租户隔离）
 *
 * 输出格式：base64(IV(12) || authTag(16) || ciphertext(N))
 * 总长度 = 28 + N 字节（base64 编码后约 ceil((28+N) * 4 / 3) 字符）
 */
import crypto from "crypto"

const ALGORITHM = "aes-256-gcm"
const IV_LENGTH = 12 // GCM 推荐 12 字节
const AUTH_TAG_LENGTH = 16
const KEY_LENGTH = 32 // SHA-256 输出 32 字节

/**
 * 派生 workspace-scoped AES-256 key。
 * 注意：`profile-` 前缀作为命名空间，未来若出现其他用途的密钥派生
 * 必须使用不同的前缀避免共用同一 key。
 */
export function deriveWorkspaceKey(workspaceId: string): Buffer {
  return crypto.createHash("sha256").update(`profile-${workspaceId}`).digest()
}

/**
 * 加密 cookie 字符串。返回 base64 编码的复合密文。
 */
export function encryptCookies(plaintext: string, workspaceId: string): string {
  const key = deriveWorkspaceKey(workspaceId)
  const iv = crypto.randomBytes(IV_LENGTH)
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv)
  const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([iv, tag, enc]).toString("base64")
}

/**
 * 解密 cookie 字符串。
 * 失败场景（抛错）：
 * - 密文长度不足 28 字节（IV + authTag）
 * - authTag 校验失败（密文被篡改）
 * - workspaceId 不匹配（跨租户解密）
 * - base64 格式错误
 */
export function decryptCookies(ciphertextB64: string, workspaceId: string): string {
  const key = deriveWorkspaceKey(workspaceId)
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

export const COOKIE_CRYPTO_META = {
  algorithm: ALGORITHM,
  ivLength: IV_LENGTH,
  authTagLength: AUTH_TAG_LENGTH,
  keyLength: KEY_LENGTH,
  /** 总固定头部长度 = IV + authTag */
  headerLength: IV_LENGTH + AUTH_TAG_LENGTH,
} as const