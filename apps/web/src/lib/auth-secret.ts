/**
 * Auth.js JWT 签名密钥解析
 *
 * P0-005: 生产环境必须显式配置 AUTH_SECRET 且满足强度要求（>= 32 字符）。
 * P0 上下文安全边界（第一批紧急止血）：
 *   - 移除非生产环境的硬编码 dev fallback（"hermesclaw-dev-secret-do-not-use-in-production"）
 *   - 所有环境均强制要求显式配置 AUTH_SECRET
 *   - 非生产环境缺失时打印显著警告并使用临时随机密钥（仅当前进程有效，重启后变更）
 *   - 这样可避免 NODE_ENV 误配导致弱密钥签名 JWT 的风险
 */
const MIN_AUTH_SECRET_LENGTH = 32

export function resolveAuthSecret(): string {
  // 构建阶段跳过校验：Next.js "Collecting page data" 加载 auth.ts 时
  // 会在模块顶层调用 resolveAuthSecret()，构建阶段缺少 AUTH_SECRET 会导致构建失败。
  // 返回占位值让模块安全加载，运行时会重新调用（NEXT_PHASE = phase-production-server）。
  if (process.env.NEXT_PHASE === "phase-production-build") {
    return "build-phase-placeholder-secret-not-used-at-runtime"
  }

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

  // P0 安全边界：不再使用硬编码 fallback
  if (process.env.NODE_ENV !== "production") {
    // 非生产环境：生成临时随机密钥并打印显著警告
    const { randomBytes } = require("crypto") as typeof import("crypto");
    const tempSecret = randomBytes(32).toString("base64");
    console.warn(
      "⚠️  [SECURITY WARNING] AUTH_SECRET not configured in non-production environment.\n" +
        "   Using a temporary random secret for this process (will change on restart).\n" +
        "   This will invalidate all existing JWT sessions on each restart.\n" +
        "   Configure AUTH_SECRET in your .env file: openssl rand -base64 32\n" +
        "   P0 上下文安全边界：硬编码 dev fallback 已移除。",
    );
    return tempSecret;
  }
  throw new Error("AUTH_SECRET is required in production")
}
