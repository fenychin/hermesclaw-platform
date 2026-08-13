/**
 * PATCH /api/schedules/[id] — 更新定时任务（启用/停用/编辑）
 * DELETE /api/schedules/[id] — 删除定时任务（critical 级高危）
 *
 * 三域归属：Hermes Control Kernel
 *
 * 安全约束：
 * - 最低角色 MEMBER；RBAC + workspaceId 归属校验
 * - 启用/停用/编辑/删除均需 checkConfirmValue(confirm=true)
 * - 删除为 critical 级，强制二次确认 + 写 AuditLog(schedule.deleted, riskLevel=high)
 */
import { withRBAC } from "@/lib/server/api-handler"
import { ApiResponse } from "@/lib/server/api-response"
import { actorFromSession } from "@/lib/server/audit"
import { checkConfirmValue } from "@/lib/server/guardrail"
import { logger } from "@/lib/logger"
import { UpdateUserScheduleRequestSchema } from "@hermesclaw/event-contracts"
import { ZodError } from "zod"
import {
  ScheduleValidationError,
  deleteSchedule,
  toScheduleDto,
  updateSchedule,
} from "@/lib/server/scheduler/schedule-service"

export const PATCH = withRBAC(
  async (req, ctx, routeContext: { params: Promise<{ id: string }> }) => {
    const { id } = await routeContext.params
    if (!id) return ApiResponse.apiError("缺少定时任务 ID", 400)

    try {
      const body = await req.json()
      const request = UpdateUserScheduleRequestSchema.parse(body)
      const guard = await checkConfirmValue(request.confirm, "修改定时任务需二次确认（body.confirm=true）")
      if (!guard.ok) {
        return ApiResponse.apiError("修改定时任务需二次确认（body.confirm=true）", 400)
      }
      const actor = await actorFromSession()
      const schedule = await updateSchedule({
        workspaceId: ctx.workspaceId,
        actor,
        scheduleId: id,
        request,
      })
      return ApiResponse.ok(schedule)
    } catch (error) {
      if (error instanceof ZodError) {
        return ApiResponse.apiError(error.issues.map((i) => i.message).join("；"), 400)
      }
      if (error instanceof ScheduleValidationError) {
        return ApiResponse.apiError(error.message, error.statusCode)
      }
      logger.error("[PATCH /api/schedules/[id]] 更新失败", {
        scheduleId: id,
        workspaceId: ctx.workspaceId,
        error: error instanceof Error ? error.message : "未知错误",
      })
      return ApiResponse.apiError(
        error instanceof Error ? error.message : "更新定时任务失败",
        500,
      )
    }
  },
  "MEMBER",
)

export const DELETE = withRBAC(
  async (req, ctx, routeContext: { params: Promise<{ id: string }> }) => {
    const { id } = await routeContext.params
    if (!id) return ApiResponse.apiError("缺少定时任务 ID", 400)

    try {
      const body = await req.json().catch(() => ({}))
      const guard = await checkConfirmValue(
        body?.confirm,
        "删除定时任务为高危操作，需二次确认（body.confirm=true）",
      )
      if (!guard.ok) {
        return ApiResponse.apiError("删除定时任务需二次确认（body.confirm=true）", 400)
      }
      const actor = await actorFromSession()
      await deleteSchedule({ workspaceId: ctx.workspaceId, actor, scheduleId: id })
      return ApiResponse.ok({ deleted: true, id })
    } catch (error) {
      if (error instanceof ScheduleValidationError) {
        return ApiResponse.apiError(error.message, error.statusCode)
      }
      logger.error("[DELETE /api/schedules/[id]] 删除失败", {
        scheduleId: id,
        workspaceId: ctx.workspaceId,
        error: error instanceof Error ? error.message : "未知错误",
      })
      return ApiResponse.apiError(
        error instanceof Error ? error.message : "删除定时任务失败",
        500,
      )
    }
  },
  "MEMBER",
)