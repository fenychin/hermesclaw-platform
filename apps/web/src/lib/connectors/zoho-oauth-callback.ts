/**
 * Zoho 统一回调路径 — 前后端共享常量（client-safe，禁止 import "server-only"）
 *
 * 2026-10-12 事故根治：统一回调路径此前在 3 处各自硬编码（oauth/start 路由、
 * oauth-callback-handler、/brain/connectors 页面展示），f21bda83 改造时三处
 * 逐字一致仅靠人肉对齐，属于再次发生 redirect_uri 漂移的温床（该类事故已有
 * b3207bae / f21bda83 / e529116d 三连）。现收敛为单一常量 + 派生函数，发起侧、
 * 回调侧、页面展示侧全部引用本模块，从结构上杜绝路径漂移。
 *
 * 多入口登记约定（「无效的重定向URL」的根因）：
 *   同一 Zoho Client 从多个访问入口发起授权（本地 http://localhost:3000、
 *   生产 https://…）时，每个入口的完整回调地址都必须逐字登记到该 Client 的
 *   Authorized Redirect URIs —— Zoho 在授权页强校验 client_id + redirect_uri
 *   组合，缺任何一条即报「无效的重定向URL」，且该错误发生在 Zoho 侧页面，
 *   回调不会发生，服务端无从感知。
 */

/** Zoho 统一回调路径（state 反查目标连接器，连接器实例零登记） */
export const ZOHO_UNIFIED_CALLBACK_PATH = "/api/connectors/zoho-oauth/callback";

/** 由访问入口 origin 派生该入口需在 Zoho 登记的完整回调地址（origin 不含尾斜杠） */
export function buildZohoUnifiedCallbackUri(origin: string): string {
  return `${origin.replace(/\/+$/, "")}${ZOHO_UNIFIED_CALLBACK_PATH}`;
}
