/**
 * GET /api/connectors/slack-oauth/callback — Slack 统一 OAuth 回调（2026-11-10）
 *
 * 对齐 Zoho（2026-10-07）/ HubSpot（2026-10-31）统一回调范式：固定路径、不带
 * 连接器实例 ID，用户在 Slack App → OAuth & Permissions → Redirect URLs 终身
 * 只登记每个访问入口一条，Slack 全部连接器实例复用，新实例零登记。
 * 目标连接器由 state 会话反查（state 单次有效 + 5 分钟 TTL，安全模型与按实例
 * 回调一致）。逻辑统一在 oauth-callback-handler.ts。
 */
import { handleOAuthCallback } from "@/lib/server/connectors/oauth-callback-handler";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request) {
  return handleOAuthCallback(req, null);
}
