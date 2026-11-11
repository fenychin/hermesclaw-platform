/**
 * Notion 统一回调路径 — 前后端共享常量（client-safe）
 *
 * 2026-11-10 事故根治（Zoho 2026-10-07 / HubSpot 2026-10-31 / Slack 2026-11-10 同宗）：
 * Notion 一键授权此前按实例派生回调 URL（/api/connectors/{connectorId}/oauth/callback）。
 * Notion Integration 的 Redirect URIs 是逐字匹配白名单，每个新/重建连接器都换 UUID，
 * 用户登记过的地址立刻失配。现对齐统一回调范式：固定路径 + state 反查 connectorId，
 * 用户在 Notion Integration 后台终身只登记每个访问入口一条，全部 Notion 实例复用。
 */

export const NOTION_UNIFIED_CALLBACK_PATH = "/api/connectors/notion-oauth/callback";

/** 由访问入口 origin 派生该入口需在 Notion 登记的完整回调地址（origin 不含尾斜杠） */
export function buildNotionUnifiedCallbackUri(origin: string): string {
  return `${origin.replace(/\/+$/, "")}${NOTION_UNIFIED_CALLBACK_PATH}`;
}
