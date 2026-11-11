/**
 * GitHub 统一回调路径 — 前后端共享常量（client-safe，禁止 import "server-only"）
 *
 * 2026-11-10 事故根治（Zoho 2026-10-07 / HubSpot 2026-10-31 / Slack 2026-11-10 同宗）：
 * GitHub 一键授权此前按实例派生回调 URL（/api/connectors/{connectorId}/oauth/callback），
 * 而 GitHub OAuth App 只有**一个** Authorization callback URL 字段（无列表）——
 * 多个连接器实例根本无法同时登记，重建连接器换 UUID 后旧登记立即失配。
 * 现对齐统一回调范式：固定路径 + state 反查 connectorId，用户在 OAuth App 后台
 * 终身只登记每个访问入口一条（本地/生产各一条），全部 GitHub 连接器实例复用。
 *
 * 三处消费方（结构性保证逐字一致）：
 *   - 发起侧：oauth/start 路由（getGitHubRedirectUri）
 *   - 回调侧：/api/connectors/github-oauth/callback 路由
 *   - 页面展示侧：/brain/connectors 连接器 Config 页回调地址复制
 */

export const GITHUB_UNIFIED_CALLBACK_PATH = "/api/connectors/github-oauth/callback";

/** 由访问入口 origin 派生该入口需在 GitHub 登记的完整回调地址（origin 不含尾斜杠） */
export function buildGitHubUnifiedCallbackUri(origin: string): string {
  return `${origin.replace(/\/+$/, "")}${GITHUB_UNIFIED_CALLBACK_PATH}`;
}
