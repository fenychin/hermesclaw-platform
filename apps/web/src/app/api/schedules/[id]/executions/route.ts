/**
 * GET /api/schedules/[id]/executions — 查询单个定时任务的执行历史（最新 50 条）
 *
 * 三域归属：Hermes Control Kernel（查询接口）
 *
 * 安全约束：
 *   - 最低角色 VIEWER
 *   - workspaceId 归属校验
 */
import { prisma } from "@/lib/prisma"
import { withRBAC } from "@/lib/server/api-handler"
import { ApiResponse } from "@/lib/server/api-response"
import { logger } from "@/lib/logger"
import { toExecutionDto } from "@/lib/server/scheduler/schedule-service"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

const MAX_EXECUTIONS = 50

export const GET = withRBAC(
  async (req, ctx, routeContext: { params: Promise<{ id: string }> }) => {
    const { id } = await routeContext.params
    if (!id) return ApiResponse.apiError("缺少定时任务 ID", 400)

    try {
      const schedule = await prisma.userSchedule.findUnique({
        where: { id },
        select: { id: true, workspaceId: true, name: true },
      })
      if (!schedule) return ApiResponse.apiError("定时任务不存在", 404)
      if (schedule.workspaceId !== ctx.workspaceId) {
        return ApiResponse.apiError("无权查看该定时任务", 403)
      }

      const { searchParams } = new URL(req.url)
      const limit = Math.min(
        parseInt(searchParams.get("limit") ?? String(MAX_EXECUTIONS), 10) || MAX_EXECUTIONS,
        MAX_EXECUTIONS,
      )

      const executions = await prisma.scheduleExecution.findMany({
        where: { scheduleId: id },
        orderBy: { triggeredAt: "desc" },
        take: limit,
      })

      return ApiResponse.ok({
        scheduleId: id,
        scheduleName: schedule.name,
        executions: executions.map(toExecutionDto),
        total: executions.length,
      })
    } catch (error) {
      logger.error("[GET /api/schedules/[id]/executions] 查询失败", {
        scheduleId: id,
        workspaceId: ctx.workspaceId,
        error: error instanceof Error ? error.message : "未知错误",
      })
      return ApiResponse.apiError(
        error instanceof Error ? error.message : "获取执行历史失败",
        500,
      )
    }
  },
  "VIEWER",
)