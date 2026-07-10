/**
 * Auth.js JWT 签名密钥解析
 *
 * P0-005: 生产环境必须显式配置 AUTH_SECRET 且满足强度要求（>= 32 字符）。
 * - 生产环境缺失或过短 → 直接抛错拒绝启动（fail-fast）
 * - 非生产环境在未配置时使用开发 fallback（仅本地开发可用）
 */
const MIN_AUTH_SECRET_LENGTH = 32

export function resolveAuthSecret(): string {
  const secret = process.env.AUTH_SECRET
  if (secret) {
    if (process.env.NODE_ENV === "production" && secret.length < MIN_AUTH_SECRET_LENGTH) {
      throw new Error(
        `AUTH_SECRET must be at least ${MIN_AUTH_SECRET_LENGTH} characters in production (current: ${secret.length}). ` +
          "Generate with: openssl rand -base64 32",
      )
    }
    return secret
  }
  if (process.env.NODE_ENV !== "production") {
    return "hermesclaw-dev-secret-do-not-use-in-production"
  }
  throw new Error("AUTH_SECRET is required in production")
}
