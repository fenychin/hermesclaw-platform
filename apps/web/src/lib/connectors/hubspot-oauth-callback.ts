/**
 * HubSpot 统一回调路径 — 前后端共享常量（client-safe，禁止 import "server-only"）
 *
 * 2026-10-31（UIRR #030 追加）：HubSpot 一键授权此前按实例派生回调 URL
 * （/api/connectors/{connectorId}/oauth/callback），每个新连接器实例都要去
 * HubSpot 应用后台逐字登记一条 Redirect URL——用户实测报「重定向 URL 与应用
 * 程序的注册重定向 URL 不匹配」。现对齐 Zoho 统一回调范式（2026-10-07）：
 * 固定路径 + state 反查 connectorId，用户在 HubSpot 应用凭据的 Redirect URL
 * 终身只登记每个访问入口一条（本地/生产各一条），新实例零登记。
 *
 * 三处消费方（结构性保证逐字一致）：
 *   - 发起侧：oauth/start 路由（getHubSpotRedirectUri）
 *   - 回调侧：/api/connectors/hubspot-oauth/callback 路由
 *   - 页面展示侧：/brain/connectors 连接器 Config 页回调地址复制
 */

export const HUBSPOT_UNIFIED_CALLBACK_PATH = "/api/connectors/hubspot-oauth/callback";

export function buildHubSpotUnifiedCallbackUri(origin: string): string {
  return `${origin.replace(/\/+$/, "")}${HUBSPOT_UNIFIED_CALLBACK_PATH}`;
}
