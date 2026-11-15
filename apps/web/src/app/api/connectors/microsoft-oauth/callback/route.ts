/**
 * GET /api/connectors/microsoft-oauth/callback — Microsoft（Outlook）统一 OAuth 回调（2026-11-10）
 *
 * 对齐 Zoho / HubSpot / Slack 统一回调范式：固定路径、不带连接器实例 ID，
 * Entra ID 应用注册每个访问入口终身只登记一条，全部 Outlook 实例复用。
 * 目标连接器由 state 会话反查（state 单次有效 + 5 分钟 TTL，安全模型不变）。
 */
import { handleOAuthCallback } from "@/lib/server/connectors/oauth-callback-handler";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request) {
  return handleOAuthCallback(req, null);
}
