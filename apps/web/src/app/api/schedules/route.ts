/**
 * GET /api/schedules  — 查询当前 workspace 的所有定时任务
 * POST /api/schedules — 创建新的定时任务
 *
 * 三域归属：Hermes Control Kernel（用户级定时任务管理）
 *
 * 安全约束：
 * - GET 最低角色 VIEWER
 * - POST 最低角色 MEMBER，需 RBAC + workspaceId 归属校验
 * - POST 创建需 checkConfirmValue 二次确认（body.confirm=true）
 * - 写操作写 AuditLog（schedule.created）
 */
import { prisma } from "@/lib/prisma";
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import { writeAuditLog, actorFromSession } from "@/lib/server/audit";
import { checkConfirmValue } from "@/lib/server/guardrail";
import { logger } from "@/lib/logger";

/** ========== GET /api/schedules — 列表查询 ========== */
export const GET = withRBAC(async (req, ctx) => {
  try {
    const schedules = await prisma.userSchedule.findMany({
      where: { workspaceId: ctx.workspaceId },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        name: true,
        cronExpression: true,
        targetWorkflowTemplateId: true,
        enabled: true,
        lastRunAt: true,
        nextRunAt: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    return ApiResponse.ok(schedules);
  } catch (error) {
    logger.error("[GET /api/schedules] 查询失败", {
      workspaceId: ctx.workspaceId,
      error: error instanceof Error ? error.message : "未知错误",
    });
    return ApiResponse.apiError(
      error instanceof Error ? error.message : "获取定时任务列表失败",
      500,
    );
  }
}, "VIEWER");

/** ========== POST /api/schedules — 创建定时任务 ========== */
export const POST = withRBAC(async (req, ctx) => {
  try {
    const body = await req.json();
    const { name, cronExpression, targetWorkflowTemplateId, confirm } = body;

    // 二次确认
    const guard = await checkConfirmValue(confirm, "创建定时任务需二次确认（body.confirm=true）");
    if (!guard.ok) {
      return ApiResponse.apiError(guard.reason ?? "需要确认", 400);
    }

    // 字段校验
    if (!name || typeof name !== "string" || name.trim().length === 0) {
      return ApiResponse.apiError("任务名称不能为空", 400);
    }
    if (!cronExpression || typeof cronExpression !== "string") {
      return ApiResponse.apiError("cron 表达式不能为空", 400);
    }

    const actor = await actorFromSession();

    const schedule = await prisma.userSchedule.create({
      data: {
        workspaceId: ctx.workspaceId,
        name: name.trim(),
        cronExpression: cronExpression.trim(),
        targetWorkflowTemplateId: targetWorkflowTemplateId ?? null,
        enabled: true,
      },
      select: {
        id: true,
        name: true,
        cronExpression: true,
        targetWorkflowTemplateId: true,
        enabled: true,
        lastRunAt: true,
        nextRunAt: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    await writeAuditLog({
      actor,
      action: "schedule.created",
      targetType: "userSchedule",
      targetId: schedule.id,
      detail: `创建定时任务 "${schedule.name}"，cron: ${schedule.cronExpression}`,
      riskLevel: "low",
      workspaceId: ctx.workspaceId,
      contextSnapshot: {
        name: schedule.name,
        cronExpression: schedule.cronExpression,
        targetWorkflowTemplateId: schedule.targetWorkflowTemplateId,
      },
    });

    logger.info("[POST /api/schedules] 定时任务创建成功", {
      scheduleId: schedule.id,
      workspaceId: ctx.workspaceId,
      actor,
    });

    return ApiResponse.ok(schedule, 201);
  } catch (error) {
    logger.error("[POST /api/schedules] 创建失败", {
      workspaceId: ctx.workspaceId,
      error: error instanceof Error ? error.message : "未知错误",
    });
    return ApiResponse.apiError(
      error instanceof Error ? error.message : "创建定时任务失败",
      500,
    );
  }
}, "MEMBER");