/**
 * Slack 统一回调路径 — 前后端共享常量（client-safe，禁止 import "server-only"）
 *
 * 2026-11-10 事故根治（与 Zoho 2026-10-07 / HubSpot 2026-10-31 同宗）：
 * Slack 一键授权此前按实例派生回调 URL（/api/connectors/{connectorId}/oauth/callback），
 * 而 Slack App 后台的 Redirect URLs 是逐字匹配白名单 —— 每个新连接器 / 重建连接器
 * 都会产生新的 UUID，用户此前登记的地址立刻失配，授权页直接报
 * 「redirect_uri did not match any configured URIs」且回调不会发生（服务端无从感知）。
 * 现对齐统一回调范式：固定路径 + state 反查 connectorId，用户在 Slack App 后台
 * 终身只登记每个访问入口一条（本地/生产各一条），全部 Slack 连接器实例复用。
 *
 * 三处消费方（结构性保证逐字一致）：
 *   - 发起侧：oauth/start 路由（getSlackRedirectUri）
 *   - 回调侧：/api/connectors/slack-oauth/callback 路由
 *   - 页面展示侧：/brain/connectors 连接器 Config 页回调地址复制
 */

export const SLACK_UNIFIED_CALLBACK_PATH = "/api/connectors/slack-oauth/callback";

/** 由访问入口 origin 派生该入口需在 Slack 登记的完整回调地址（origin 不含尾斜杠） */
export function buildSlackUnifiedCallbackUri(origin: string): string {
  return `${origin.replace(/\/+$/, "")}${SLACK_UNIFIED_CALLBACK_PATH}`;
}
