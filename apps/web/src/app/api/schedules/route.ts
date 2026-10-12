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
import { AuditAction } from "@orrix/agent-os/event-contracts";
import { checkConfirmValue } from "@/lib/server/guardrail";
import { cronExpressionSchema } from "@/lib/server/scheduler/cron-utils";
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
        // v3.00.18.04-beta: 暴露新字段,供前端展示与编辑
        brandKeywords: true,
        notifyChannels: true,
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
    const { name, cronExpression, targetWorkflowTemplateId, templateId, confirm, description,
            brandKeywords, notifyChannels } = body;

    // 二次确认
    const guard = await checkConfirmValue(confirm, "创建定时任务需二次确认（body.confirm=true）");
    if (!guard.ok) {
      return ApiResponse.apiError("创建定时任务需二次确认（body.confirm=true）", 400);
    }

    // 字段校验：若提供 templateId，从模板预填默认值
    let resolvedName = name;
    let resolvedCron = cronExpression;
    let resolvedWorkflowTemplateId = targetWorkflowTemplateId ?? null;
    // v3.00.18.04-beta: 通道默认值,优先使用模板默认值,再降级 ["email"]
    let resolvedNotifyChannels: string[] | null = null;

    if (templateId && templateId !== "__ai_generated__") {
      const { findTemplate } = await import("@/lib/server/scheduler/automation-templates");
      const tpl = findTemplate(templateId);
      if (!tpl) {
        return ApiResponse.apiError(`模板不存在：${templateId}`, 400, "TEMPLATE_NOT_FOUND");
      }
      // 模板预填（调用方可覆盖）
      resolvedName = resolvedName ?? tpl.title;
      resolvedCron = resolvedCron ?? tpl.defaultCron;
      resolvedWorkflowTemplateId = resolvedWorkflowTemplateId ?? tpl.targetWorkflowTemplateId;
      // 模板默认通知通道
      resolvedNotifyChannels = tpl.notifyChannelsDefault ?? ["email"];
    }

    // v3.00.18.04-beta: 用户传入的 notifyChannels 优先于模板默认
    if (notifyChannels !== undefined) {
      if (Array.isArray(notifyChannels)) {
        const known = ["email", "webhook", "feishu", "wecom", "openclaw"];
        resolvedNotifyChannels = notifyChannels.filter((c: unknown) =>
          typeof c === "string" && known.includes(c as string)
        );
      } else if (notifyChannels === null) {
        resolvedNotifyChannels = null;
      }
    }
    // 兜底:未指定通道且无模板默认时,使用 ["email"]
    if (resolvedNotifyChannels === null && (notifyChannels === undefined || notifyChannels !== null)) {
      // 用户未显式禁用(notifyChannels !== null),且无模板默认,使用 email
      if (notifyChannels === undefined) {
        resolvedNotifyChannels = ["email"];
      }
    }

    // 字段校验
    if (!resolvedName || typeof resolvedName !== "string" || resolvedName.trim().length === 0) {
      return ApiResponse.apiError("任务名称不能为空", 400);
    }
    if (!resolvedCron || typeof resolvedCron !== "string") {
      return ApiResponse.apiError("cron 表达式不能为空", 400);
    }
    // S-R2 修复：cron 表达式必须通过格式校验后才允许进入调度器 / OpenClaw
    const cronCheck = cronExpressionSchema.safeParse(resolvedCron);
    if (!cronCheck.success) {
      return ApiResponse.apiError(
        cronCheck.error.issues[0]?.message ?? "cron 表达式不合法",
        400,
        "INVALID_CRON",
      );
    }

    const actor = await actorFromSession();

    // 优先走 OpenClaw Cron API，失败自动降级到本地 Prisma
    const { createScheduleViaOpenClaw } = await import("@/lib/server/adapters/openclaw/cron-adapter");
    const result = await createScheduleViaOpenClaw({
      name: resolvedName.trim(),
      cronExpression: resolvedCron.trim(),
      description: description?.trim() || undefined,
      workspaceId: ctx.workspaceId,
      workflowId: resolvedWorkflowTemplateId ?? undefined,
      enabled: templateId !== "__ai_generated__", // AI 生成的待确认
    });

    // 回填 templateId/targetWorkflowTemplateId/brandKeywords/notifyChannels
    // (OpenClaw Cron 不存储这些 Hermes 扩展字段,需在本地 Prisma 补写)
    const updateData: Record<string, unknown> = {};
    if (templateId) updateData.templateId = templateId;
    if (resolvedWorkflowTemplateId) updateData.targetWorkflowTemplateId = resolvedWorkflowTemplateId;
    // v3.00.18.04-beta: 写入用户配置的品牌关键词与通知通道
    if (brandKeywords !== undefined) {
      updateData.brandKeywords = typeof brandKeywords === "string" ? brandKeywords.trim() || null : null;
    }
    if (resolvedNotifyChannels !== null) {
      updateData.notifyChannels = resolvedNotifyChannels;
    }

    if (Object.keys(updateData).length > 0) {
      await prisma.userSchedule.update({
        where: { id: result.id },
        data: updateData,
      }).catch(() => {}); // 非关键，静默失败
    }

    await writeAuditLog({
      actor,
      action: AuditAction.SCHEDULE_CREATED,
      targetType: "userSchedule",
      targetId: result.id,
      detail: `创建定时任务 "${result.name}"，cron: ${result.cronExpression}，来源: ${result.source}${templateId ? `，模板: ${templateId}` : ""}`,
      riskLevel: "low",
      workspaceId: ctx.workspaceId,
      contextSnapshot: {
        name: result.name,
        description: result.description,
        cronExpression: result.cronExpression,
        source: result.source,
        openclawJobId: result.openclawJobId,
        templateId: templateId ?? null,
      },
    });

    logger.info("[POST /api/schedules] 定时任务创建成功", {
      scheduleId: result.id,
      workspaceId: ctx.workspaceId,
      actor,
      source: result.source,
      templateId: templateId ?? null,
    });

    // P1-3.4 修复：补写 ExecutionEvent（schedule.created 落库）
    // schedule 直接驱动任务执行（cron 触发 → workflow run），属于执行证据链一部分
    // 与 schedules/[id]/trigger/route.ts:290 的 trigger 场景对齐
    try {
      await prisma.executionEvent.create({
        data: {
          eventId: `evt_schedule_created_${result.id}_${Date.now()}`,
          taskId: `schedule-${result.id}`,
          workflowRunId: `schedule-create-${ctx.workspaceId}`,
          runtimeId: result.source === "openclaw" ? "openclaw-cron" : "scheduler",
          eventType: "schedule.created",
          status: "completed",
          timestamp: new Date(),
          payload: {
            scheduleId: result.id,
            name: result.name,
            cronExpression: result.cronExpression,
            source: result.source,
            openclawJobId: result.openclawJobId,
            templateId: templateId ?? null,
            targetWorkflowTemplateId: resolvedWorkflowTemplateId,
            actor,
          },
          version: "1.0",
          workspaceId: ctx.workspaceId,
        },
      });
    } catch (eventErr) {
      logger.error("[POST /api/schedules] Failed to write ExecutionEvent", {
        action: "schedule.created.execution_event.write_failed",
        scheduleId: result.id,
        workspaceId: ctx.workspaceId,
        errorMessage: eventErr instanceof Error ? eventErr.message : String(eventErr),
      });
    }

    return ApiResponse.ok({
      id: result.id,
      name: result.name,
      description: result.description,
      cronExpression: result.cronExpression,
      enabled: result.enabled,
      source: result.source,
      openclawJobId: result.openclawJobId,
    });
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