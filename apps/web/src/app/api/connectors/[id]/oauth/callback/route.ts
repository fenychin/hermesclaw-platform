/**
 * GET /api/connectors/[id]/oauth/callback — 连接器 OAuth 回调（按实例，向后兼容）
 *
 * 2026-11-10 起所有 OAuth provider 的发起侧均改用固定统一回调
 * （/api/connectors/{provider}-oauth/callback，state 反查 connectorId），本路由
 * 不再被新授权流程产生，仅保留给仍在旧地址完成中的授权与既有登记。
 * 逻辑统一在 oauth-callback-handler.ts（与统一回调共享）。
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
