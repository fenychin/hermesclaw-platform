/**
 * GET /api/connectors/zoho-oauth/callback — Zoho 统一 OAuth 回调（2026-10-07）
 *
 * 固定路径、不带连接器实例 ID：用户在 Zoho API Console 的 Authorized Redirect
 * URI 终身只登记这一条，Zoho CRM / Zoho Mail / 未来任何 Zoho 连接器实例全部
 * 复用，新实例零登记。目标连接器由 state 会话反查（state 单次有效 + 5 分钟
 * TTL，安全模型与按实例回调一致）。逻辑统一在 oauth-callback-handler.ts。
 */
import { handleOAuthCallback } from "@/lib/server/connectors/oauth-callback-handler";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request) {
  return handleOAuthCallback(req, null);
}
