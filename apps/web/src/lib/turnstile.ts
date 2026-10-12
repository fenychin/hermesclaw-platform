/**
 * Cloudflare Turnstile 官方测试密钥判定。
 *
 * 测试密钥（Always passes / Always blocks）在非 localhost 真实域名上
 * 不提供有效验证：前端拿不到 token 或永远被拒绝。此时启用 DISABLE_TURNSTILE
 * 与不启用在安全上完全等价，因此生产环境门禁允许测试密钥 + DISABLE 组合。
 * 一旦配置真实密钥，门禁重新生效。
 *
 * 本模块无 server-only 依赖，client 与 server 共用。
 */
export const TURNSTILE_TEST_SITEKEY_PREFIXES = [
  "1x000000000000000000", // Always passes
  "2x000000000000000000", // Always blocks
];

export const TURNSTILE_TEST_SECRET_PREFIXES = [
  "1x0000000000000000000000000000000", // Always passes
  "2x0000000000000000000000000000000", // Always blocks
];

export function isTurnstileTestSiteKey(siteKey?: string | null): boolean {
  if (!siteKey) return false;
  return TURNSTILE_TEST_SITEKEY_PREFIXES.some((p) => siteKey.startsWith(p));
}

export function isTurnstileTestSecret(secret?: string | null): boolean {
  if (!secret) return false;
  return TURNSTILE_TEST_SECRET_PREFIXES.some((p) => secret.startsWith(p));
}
