/**
 * POST /api/schedules/[id]/trigger — 立即执行定时任务（不等待 cron）
 *
 * 三域归属：Hermes Control Kernel + OpenClaw Execution Runtime
 *
 * 安全约束：
 *   - 最低角色 MEMBER
 *   - 必传 confirm=true
 *   - 走 checkAutomationGate，按 riskLevel/automationLevel 拦截
 *   - 审计：schedule.execution.{started,completed,failed} + schedule.execution.triggered（manual）
 */
import { withRBAC } from "@/lib/server/api-handler"
import { ApiResponse } from "@/lib/server/api-response"
import { actorFromSession } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import { ZodError } from "zod"
import {
  ScheduleValidationError,
  triggerSchedule,
} from "@/lib/server/scheduler/schedule-service"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

export const POST = withRBAC(
  async (req, ctx, routeContext: { params: Promise<{ id: string }> }) => {
    const { id } = await routeContext.params
    if (!id) return ApiResponse.apiError("缺少定时任务 ID", 400)

    try {
      const body = await req.json().catch(() => ({}))
      const confirm = body?.confirm === true
      if (!confirm) {
        return ApiResponse.apiError("手动触发需二次确认（body.confirm=true）", 400)
      }
      const actor = await actorFromSession()
      const result = await triggerSchedule({
        workspaceId: ctx.workspaceId,
        actor,
        scheduleId: id,
        triggerType: "manual",
      })
      return ApiResponse.ok({
        executionId: result.executionId,
        scheduleId: id,
        status: result.status,
        workflowRunId: result.workflowRunId,
        triggeredAt: new Date().toISOString(),
      })
    } catch (error) {
      if (error instanceof ZodError) {
        return ApiResponse.apiError(error.issues.map((i) => i.message).join("；"), 400)
      }
      if (error instanceof ScheduleValidationError) {
        return ApiResponse.apiError(error.message, error.statusCode)
      }
      logger.error("[POST /api/schedules/[id]/trigger] 触发失败", {
        scheduleId: id,
        workspaceId: ctx.workspaceId,
        error: error instanceof Error ? error.message : "未知错误",
      })
      return ApiResponse.apiError(
        error instanceof Error ? error.message : "触发定时任务失败",
        500,
      )
    }
  },
  "MEMBER",
)