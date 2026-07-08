/**
 * Auth.js JWT 签名密钥解析
 *
 * - 生产环境必须显式配置 AUTH_SECRET，否则直接抛错拒绝启动。
 * - 非生产环境在未配置时使用开发 fallback（仅本地开发可用）。
 */
export function resolveAuthSecret(): string {
  if (process.env.AUTH_SECRET) return process.env.AUTH_SECRET;
  if (process.env.NODE_ENV !== "production") {
    return "hermesclaw-dev-secret-do-not-use-in-production";
  }
  throw new Error("AUTH_SECRET is required in production");
}
