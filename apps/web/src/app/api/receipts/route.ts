/**
 * GET /api/receipts —— workspace 全局最近 ActionReceipt 列表（§L.12 批次 C P2.2）
 *
 * 数据源：receipt-store.listRecentReceipts
 * 三域归属：OpenClaw Execution Runtime（回执查询）
 *
 * 治理对齐（AGENTS.md）：
 * - §6.1 RBAC：强制 workspaceId 隔离
 * - §3.4 幂等：每条 receipt 自带 idempotencyKey 用于去重
 */
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import { listRecentReceipts } from "@/lib/server/receipt-store";
import type { WorkspaceContext } from "@/lib/workspace";

export const dynamic = "force-dynamic";

export const GET = withRBAC(async (req: Request, ctx: WorkspaceContext) => {
  const workspaceId = ctx.workspaceId;

  const url = new URL(req.url);
  const limit = Math.min(
    Math.max(parseInt(url.searchParams.get("limit") || "50", 10) || 50, 1),
    200,
  );

  try {
    const receipts = await listRecentReceipts(workspaceId, limit);
    return ApiResponse.ok({
      receipts,
      count: receipts.length,
      workspaceId,
    });
  } catch (error) {
    return ApiResponse.apiError(
      error instanceof Error ? error.message : "获取回执列表失败",
      500,
    );
  }
}, "VIEWER");
