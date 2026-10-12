/**
 * GET /api/connectors/[id]/oauth/callback — 连接器 OAuth 回调（按实例回调）
 *
 * 用户在平台登记的是带连接器 ID 的回调地址时走本路由；逻辑统一在
 * oauth-callback-handler.ts（与 zoho-oauth 统一回调共享）。
 */
import { handleOAuthCallback } from "@/lib/server/connectors/oauth-callback-handler";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  return handleOAuthCallback(req, id);
}
