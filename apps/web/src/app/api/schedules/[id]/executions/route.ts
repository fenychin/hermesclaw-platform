/**
 * GET /api/schedules/[id]/executions — 查询定时任务的执行历史
 *
 * 三域归属：Hermes Control Kernel（查询接口）
 *
 * 安全约束：
 *   - 最低角色 VIEWER
 *   - RBAC workspaceId 归属校验（防止跨租户访问）
 *   - 默认返回最近 50 条（按 triggeredAt DESC）
 */
import { prisma } from "@/lib/prisma";
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** 单次最多返回的执行记录数 */
const MAX_EXECUTIONS = 50;

export const GET = withRBAC(
  async (req, ctx, routeContext: { params: Promise<{ id: string }> }) => {
    const { id } = await routeContext.params;
    if (!id) return ApiResponse.apiError("缺少定时任务 ID", 400);

    try {
      // 校验归属
      const schedule = await prisma.userSchedule.findUnique({
        where: { id },
        select: { id: true, workspaceId: true, name: true },
      });
      if (!schedule) {
        return ApiResponse.apiError("定时任务不存在", 404);
      }
      if (schedule.workspaceId !== ctx.workspaceId) {
        return ApiResponse.apiError("无权查看该定时任务", 403);
      }

      const { searchParams } = new URL(req.url);
      const limit = Math.min(
        parseInt(searchParams.get("limit") ?? String(MAX_EXECUTIONS), 10) || MAX_EXECUTIONS,
        MAX_EXECUTIONS,
      );

      const executions = await prisma.scheduleExecution.findMany({
        where: { scheduleId: id },
        orderBy: { triggeredAt: "desc" },
        take: limit,
        select: {
          id: true,
          scheduleId: true,
          triggeredAt: true,
          finishedAt: true,
          status: true,
          triggerType: true,
          workflowRunId: true,
          errorMessage: true,
          output: true,
        },
      });

      return ApiResponse.ok({
        scheduleId: id,
        scheduleName: schedule.name,
        executions,
        total: executions.length,
      });
    } catch (error) {
      logger.error("[GET /api/schedules/[id]/executions] 查询失败", {
        scheduleId: id,
        workspaceId: ctx.workspaceId,
        error: error instanceof Error ? error.message : "未知错误",
      });
      return ApiResponse.apiError(
        error instanceof Error ? error.message : "获取执行历史失败",
        500,
      );
    }
  },
  "VIEWER",
);
