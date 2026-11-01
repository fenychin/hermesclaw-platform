/**
 * OAuth 一键授权 registryType 白名单（前后端共享单一真相源）
 *
 * 背景：此前白名单在后端 oauth-providers.ts（OAUTH_REGISTRY_TYPES）与前端
 * brain/connectors/page.tsx（本地硬编码数组）双轨维护，靠注释人肉对齐，
 * 已发生一次漂移（slack/notion/hubspot 后端未接入时前端无法感知）。
 * 本模块为 client-safe 纯常量（无 server-only），前后端 import 同一份。
 *
 * 2026-10-30：slack / notion / hubspot 接入 OAuth2 一键授权通道
 * （2026-10-05 Zoho 模式：Client ID/Secret 两字段 + 回调地址登记即可完成授权）。
 */
export const OAUTH_REGISTRY_TYPES = [
  "github",
  "gmail",
  "outlook",
  "slack",
  "notion",
  "hubspot",
  "zoho-crm",
  "zoho-mail",
] as const;

export type OAuthRegistryType = (typeof OAUTH_REGISTRY_TYPES)[number];

/** 是否已接入 OAuth 一键授权通道 */
export function isOAuthRegistryType(registryType: string): registryType is OAuthRegistryType {
  return (OAUTH_REGISTRY_TYPES as readonly string[]).includes(registryType);
}
