/**
 * GET /api/schedules — 查询当前 workspace 的所有定时任务
 * POST /api/schedules — 创建新的定时任务（必须绑定真实模板）
 *
 * 三域归属：Hermes Control Kernel（用户级定时任务管理）
 *
 * 安全约束：
 * - GET 最低角色 VIEWER
 * - POST 最低角色 MEMBER；POST 创建需 checkConfirmValue(confirm=true)
 * - 写操作写 AuditLog（schedule.created / schedule.updated / schedule.deleted）
 */
import { prisma } from "@/lib/prisma"
import { withRBAC } from "@/lib/server/api-handler"
import { ApiResponse } from "@/lib/server/api-response"
import { actorFromSession } from "@/lib/server/audit"
import { checkConfirmValue } from "@/lib/server/guardrail"
import { logger } from "@/lib/logger"
import { CreateUserScheduleRequestSchema } from "@hermesclaw/event-contracts"
import { ZodError } from "zod"
import {
  ScheduleValidationError,
  createSchedule,
  toScheduleDto,
} from "@/lib/server/scheduler/schedule-service"

export const GET = withRBAC(async (_req, ctx) => {
  try {
    const schedules = await prisma.userSchedule.findMany({
      where: { workspaceId: ctx.workspaceId },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        workspaceId: true,
        name: true,
        description: true,
        cronExpression: true,
        timezone: true,
        packId: true,
        packVersion: true,
        workflowId: true,
        templateId: true,
        inputContext: true,
        schedulerOwner: true,
        openclawJobId: true,
        enabled: true,
        lastRunAt: true,
        nextRunAt: true,
        consecutiveFailures: true,
        lastError: true,
        createdAt: true,
        updatedAt: true,
      },
    })
    return ApiResponse.ok(schedules.map(toScheduleDto))
  } catch (error) {
    logger.error("[GET /api/schedules] 查询失败", {
      workspaceId: ctx.workspaceId,
      error: error instanceof Error ? error.message : "未知错误",
    })
    return ApiResponse.apiError(
      error instanceof Error ? error.message : "获取定时任务列表失败",
      500,
    )
  }
}, "VIEWER")

export const POST = withRBAC(async (req, ctx) => {
  try {
    const body = await req.json()
    const request = CreateUserScheduleRequestSchema.parse(body)
    const guard = await checkConfirmValue(request.confirm, "创建定时任务需二次确认（body.confirm=true）")
    if (!guard.ok) {
      return ApiResponse.apiError("创建定时任务需二次确认（body.confirm=true）", 400)
    }
    const actor = await actorFromSession()
    const schedule = await createSchedule({
      workspaceId: ctx.workspaceId,
      actor,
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
    logger.error("[POST /api/schedules] 创建失败", {
      workspaceId: ctx.workspaceId,
      error: error instanceof Error ? error.message : "未知错误",
    })
    return ApiResponse.apiError(
      error instanceof Error ? error.message : "创建定时任务失败",
      500,
    )
  }
}, "MEMBER")