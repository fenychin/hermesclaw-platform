/**
 * GET /api/projects/[id]/receipts — 项目级 ActionReceipt 聚合查询
 *
 * 三域归属：OpenClaw Execution Runtime（回执查询）
 *
 * 按 project.id 查询关联的 workflowRuns → 聚合所有 run 的 ActionReceipt 回执，
 * 天然支持多 connector 聚合（一个 run 可能涉及多个 connector 的 receipt）。
 *
 * 安全约束：
 * - RBAC 最低角色 VIEWER
 * - workspace 边界校验：project 必须属于当前 ctx.workspaceId（防跨租户越权）
 * - runIds 上限 50（按 createdAt desc），避免单次请求聚合过多数据
 *
 * 返回字段对齐 receipt-store.ts 的 EnrichedReceipt。
 */
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import { logger } from "@/lib/logger";
import { getProjectWorkflowRunIds } from "@/lib/server/project-service";
import { assertProjectAccess } from "@/lib/server/project-access";
import { getEnrichedReceiptsByWorkflowRun, type EnrichedReceipt } from "@/lib/server/receipt-store";
import type { WorkspaceContext } from "@/lib/workspace";

export const GET = withRBAC(async (req: Request, ctx: WorkspaceContext, routeContext: { params: Promise<{ id: string }> }) => {
  const { id: projectId } = await routeContext.params;
  if (!projectId) return ApiResponse.apiError("缺少项目 ID", 400);

  // 限制单次返回的回执数量上限，避免拖慢抽屉展开体验
  const url = new URL(req.url);
  const limit = Math.min(
    Math.max(parseInt(url.searchParams.get("limit") || "20", 10) || 20, 1),
    100,
  );

  try {
    // 0. 项目成员门禁（2026-10-15 项目多用户协作）：非成员 404 防枚举
    const access = await assertProjectAccess(ctx, projectId, "VIEWER");
    if (access instanceof Response) return access;
    // 1. 校验 project 属于当前 workspace（防越权），并取 workflowRunIds
    const projectRuns = await getProjectWorkflowRunIds(ctx.workspaceId, projectId);
    if (!projectRuns.ok) {
      const status = projectRuns.reason === "not_found" ? 404 : 403;
      const message =
        projectRuns.reason === "not_found" ? "项目不存在" : "无权访问该项目";
      return ApiResponse.apiError(message, status);
    }

    // 2. project 无关联 run → 直接返回空数组（覆盖"project 无任何 run"场景）
    if (projectRuns.workflowRunIds.length === 0) {
      logger.info("[GET /api/projects/[id]/receipts] project 无关联 workflowRun", {
        projectId,
        workspaceId: ctx.workspaceId,
      });
      return ApiResponse.ok({ receipts: [], workflowRunCount: 0 });
    }

    // 3. 按 runIds 聚合查询所有回执，单 run 多 connector 自然聚合
    //    使用 Promise.all 并发查询（runIds 上限 50，并发可控）
    const allReceipts: EnrichedReceipt[] = [];
    const receiptsPerRun = await Promise.all(
      projectRuns.workflowRunIds.map((runId) =>
        getEnrichedReceiptsByWorkflowRun(ctx.workspaceId, runId),
      ),
    );
    for (const list of receiptsPerRun) {
      for (const r of list) {
        allReceipts.push(r);
        if (allReceipts.length >= limit) break;
      }
      if (allReceipts.length >= limit) break;
    }

    // 4. 按 executedAt desc 排序（最新在前），便于前端展示
    allReceipts.sort((a, b) => {
      const ta = new Date(a.executedAt).getTime();
      const tb = new Date(b.executedAt).getTime();
      return tb - ta;
    });

    logger.info("[GET /api/projects/[id]/receipts] 聚合查询成功", {
      projectId,
      workspaceId: ctx.workspaceId,
      runCount: projectRuns.workflowRunIds.length,
      receiptCount: allReceipts.length,
    });

    return ApiResponse.ok({
      receipts: allReceipts.slice(0, limit),
      workflowRunCount: projectRuns.workflowRunIds.length,
    });
  } catch (error) {
    logger.error("[GET /api/projects/[id]/receipts] 聚合查询失败", {
      projectId,
      workspaceId: ctx.workspaceId,
      error: error instanceof Error ? error.message : "未知错误",
    });
    return ApiResponse.apiError(
      error instanceof Error ? error.message : "获取项目回执列表失败",
      500,
    );
  }
}, "VIEWER");
