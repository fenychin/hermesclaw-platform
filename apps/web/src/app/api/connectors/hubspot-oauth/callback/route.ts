/**
 * GET /api/connectors/hubspot-oauth/callback — HubSpot 统一 OAuth 回调（2026-10-31）
 *
 * 对齐 Zoho 统一回调范式（2026-10-07）：固定路径、不带连接器实例 ID，用户在
 * HubSpot 应用凭据的 Redirect URL 终身只登记每个访问入口一条，HubSpot 全部
 * 连接器实例复用，新实例零登记。目标连接器由 state 会话反查（state 单次有效
 * + TTL，安全模型与按实例回调一致）。逻辑统一在 oauth-callback-handler.ts。
 */
import { handleOAuthCallback } from "@/lib/server/connectors/oauth-callback-handler";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request) {
  return handleOAuthCallback(req, null);
}
