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
        description: true,
        cronExpression: true,
        targetWorkflowTemplateId: true,
        templateId: true,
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
    const { name, cronExpression, targetWorkflowTemplateId, templateId, confirm, description } = body;

    // 二次确认
    const guard = await checkConfirmValue(confirm, "创建定时任务需二次确认（body.confirm=true）");
    if (!guard.ok) {
      return ApiResponse.apiError("创建定时任务需二次确认（body.confirm=true）", 400);
    }

    // 字段校验：若提供 templateId，从模板预填默认值
    let resolvedName = name;
    let resolvedCron = cronExpression;
    let resolvedWorkflowTemplateId = targetWorkflowTemplateId ?? null;

    if (templateId) {
      const { findTemplate } = await import("@/lib/server/scheduler/automation-templates");
      const tpl = findTemplate(templateId);
      if (!tpl) {
        return ApiResponse.apiError(`模板不存在：${templateId}`, 400, "TEMPLATE_NOT_FOUND");
      }
      // 模板预填（调用方可覆盖）
      resolvedName = resolvedName ?? tpl.title;
      resolvedCron = resolvedCron ?? tpl.defaultCron;
      resolvedWorkflowTemplateId = resolvedWorkflowTemplateId ?? tpl.targetWorkflowTemplateId;
    }

    // 字段校验
    if (!resolvedName || typeof resolvedName !== "string" || resolvedName.trim().length === 0) {
      return ApiResponse.apiError("任务名称不能为空", 400);
    }
    if (!resolvedCron || typeof resolvedCron !== "string") {
      return ApiResponse.apiError("cron 表达式不能为空", 400);
    }

    // 计算下次执行时间（心跳机制闭环关键）
    const { computeNextRunAt } = await import("@/lib/server/scheduler/cron-utils");
    const nextRunAt = computeNextRunAt(resolvedCron.trim());

    const actor = await actorFromSession();

    const schedule = await prisma.userSchedule.create({
      data: {
        workspaceId: ctx.workspaceId,
        name: resolvedName.trim(),
        description: description?.trim() || null,
        cronExpression: resolvedCron.trim(),
        targetWorkflowTemplateId: resolvedWorkflowTemplateId,
        templateId: templateId ?? null,
        enabled: true,
        nextRunAt, // 设置下次执行时间，确保 cron tick 能正确触发
      },
      select: {
        id: true,
        name: true,
        description: true,
        cronExpression: true,
        targetWorkflowTemplateId: true,
        templateId: true,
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
      detail: `创建定时任务 "${schedule.name}"，cron: ${schedule.cronExpression}${templateId ? `，模板: ${templateId}` : ""}`,
      riskLevel: "low",
      workspaceId: ctx.workspaceId,
      contextSnapshot: {
        name: schedule.name,
        description: schedule.description,
        cronExpression: schedule.cronExpression,
        targetWorkflowTemplateId: schedule.targetWorkflowTemplateId,
        templateId: templateId ?? null,
      },
    });

    logger.info("[POST /api/schedules] 定时任务创建成功", {
      scheduleId: schedule.id,
      workspaceId: ctx.workspaceId,
      actor,
      templateId: templateId ?? null,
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