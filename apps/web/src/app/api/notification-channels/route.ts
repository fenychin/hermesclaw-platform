/**
 * GET /api/notification-channels — 列出当前 workspace 全部通知渠道
 *
 * v3.00.20.02-beta：自动化页面顶部"通知渠道"状态条使用
 */
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import { ensureLoaded, listBindings } from "@/lib/server/notification-channels/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = withRBAC(async (_req, ctx) => {
  // 冷启动后先从 DB 恢复 connected 态（幂等，进程生命周期内只读一次）
  await ensureLoaded(ctx.workspaceId);
  const channels = listBindings(ctx.workspaceId);
  return ApiResponse.ok({ channels });
}, "VIEWER");
