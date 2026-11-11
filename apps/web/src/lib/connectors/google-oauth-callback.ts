/**
 * Google（Gmail）统一回调路径 — 前后端共享常量（client-safe）
 *
 * 2026-11-10 事故根治（Zoho 2026-10-07 / HubSpot 2026-10-31 / Slack 2026-11-10 同宗）：
 * Gmail 一键授权此前按实例派生回调 URL（/api/connectors/{connectorId}/oauth/callback）。
 * Google OAuth 客户端的「已获授权的重定向 URI」是逐字匹配白名单，每个新/重建连接器
 * 都换 UUID，用户登记过的地址立刻失配，授权页报 redirect_uri_mismatch。
 * 现对齐统一回调范式：固定路径 + state 反查 connectorId，用户在 Google Cloud Console
 * 终身只登记每个访问入口一条（本地/生产各一条），全部 Gmail 连接器实例复用。
 */

export const GOOGLE_UNIFIED_CALLBACK_PATH = "/api/connectors/google-oauth/callback";

/** 由访问入口 origin 派生该入口需在 Google 登记的完整回调地址（origin 不含尾斜杠） */
export function buildGoogleUnifiedCallbackUri(origin: string): string {
  return `${origin.replace(/\/+$/, "")}${GOOGLE_UNIFIED_CALLBACK_PATH}`;
}
