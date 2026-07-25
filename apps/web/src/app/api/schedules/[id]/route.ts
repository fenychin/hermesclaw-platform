/**
 * PATCH /api/schedules/[id] — 更新定时任务（启用/停用/编辑）
 * DELETE /api/schedules/[id] — 删除定时任务
 *
 * 三域归属：Hermes Control Kernel（用户级定时任务管理）
 *
 * 安全约束：
 * - 最低角色 MEMBER，需 RBAC + workspaceId 归属校验
 * - 启用/停用需 checkConfirmValue 二次确认（body.confirm=true）
 * - 删除为 critical 级高危操作，强制 checkConfirmValue(confirm=true)
 * - 写操作写 AuditLog（schedule.enabled / schedule.disabled / schedule.updated / schedule.deleted）
 */
import { prisma } from "@/lib/prisma";
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import { writeAuditLog, actorFromSession } from "@/lib/server/audit";
import { AuditAction } from "@hermesclaw/event-contracts";
import { checkConfirmValue } from "@/lib/server/guardrail";
import { logger } from "@/lib/logger";

export const PATCH = withRBAC(
  async (req, ctx, routeContext: { params: Promise<{ id: string }> }) => {
    const { id } = await routeContext.params;
    if (!id) return ApiResponse.apiError("缺少定时任务 ID", 400);

    try {
      const body = await req.json();
      const { name, cronExpression, enabled, description, confirm } = body;

      // 二次确认
      const guard = await checkConfirmValue(
        confirm,
        "修改定时任务需二次确认（body.confirm=true）",
      );
      if (!guard.ok) {
        return ApiResponse.apiError("修改定时任务需二次确认（body.confirm=true）", 400);
      }

      // 校验归属
      const existing = await prisma.userSchedule.findUnique({
        where: { id },
        select: { id: true, workspaceId: true, name: true, enabled: true, description: true },
      });
      if (!existing) {
        return ApiResponse.apiError("定时任务不存在", 404);
      }
      if (existing.workspaceId !== ctx.workspaceId) {
        return ApiResponse.apiError("无权修改该定时任务", 403);
      }

      const actor = await actorFromSession();

      // 构建更新数据
      const updateData: Record<string, unknown> = {};
      if (name !== undefined) updateData.name = name;
      if (description !== undefined) updateData.description = description?.trim() || null;
      if (cronExpression !== undefined) {
        updateData.cronExpression = cronExpression;
        // 重新计算下次执行时间（心跳机制闭环关键）
        const { computeNextRunAt } = await import("@/lib/server/scheduler/cron-utils");
        updateData.nextRunAt = computeNextRunAt(cronExpression);
      }

      // 启用/停用 — 记录具体审计 action
      let auditAction = "schedule.updated";
      let auditDetail = `更新定时任务 "${existing.name}"`;
      let riskLevel: "low" | "medium" = "low";

      if (enabled !== undefined) {
        updateData.enabled = enabled;
        if (enabled && !existing.enabled) {
          auditAction = "schedule.enabled";
          auditDetail = `启用定时任务 "${existing.name}"`;
        } else if (!enabled && existing.enabled) {
          auditAction = "schedule.disabled";
          auditDetail = `停用定时任务 "${existing.name}"`;
          riskLevel = "medium";
        }
      }

      if (Object.keys(updateData).length === 0) {
        return ApiResponse.apiError("没有需要更新的字段", 400);
      }

      const updated = await prisma.userSchedule.update({
        where: { id },
        data: updateData,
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
        action: auditAction,
        targetType: "userSchedule",
        targetId: updated.id,
        detail: auditDetail,
        riskLevel,
        workspaceId: ctx.workspaceId,
        contextSnapshot: {
          previous: { name: existing.name, enabled: existing.enabled },
          current: { name: updated.name, enabled: updated.enabled },
        },
      });

      logger.info(`[PATCH /api/schedules/[id]] ${auditAction}`, {
        scheduleId: id,
        workspaceId: ctx.workspaceId,
        actor,
      });

      return ApiResponse.ok(updated);
    } catch (error) {
      logger.error("[PATCH /api/schedules/[id]] 更新失败", {
        scheduleId: id,
        workspaceId: ctx.workspaceId,
        error: error instanceof Error ? error.message : "未知错误",
      });
      return ApiResponse.apiError(
        error instanceof Error ? error.message : "更新定时任务失败",
        500,
      );
    }
  },
  "MEMBER",
);

// ============================================================
// DELETE /api/schedules/[id] — 删除定时任务（critical 级高危）
// ============================================================

export const DELETE = withRBAC(
  async (req, ctx, routeContext: { params: Promise<{ id: string }> }) => {
    const { id } = await routeContext.params;
    if (!id) return ApiResponse.apiError("缺少定时任务 ID", 400);

    try {
      const body = await req.json().catch(() => ({}));
      const { confirm } = body;

      // 删除为 critical 级高危操作，强制二次确认
      const guard = await checkConfirmValue(
        confirm,
        "删除定时任务为高危操作，需二次确认（body.confirm=true）",
      );
      if (!guard.ok) {
        return ApiResponse.apiError("删除定时任务需二次确认（body.confirm=true）", 400);
      }

      // 校验归属
      const existing = await prisma.userSchedule.findUnique({
        where: { id },
        select: { id: true, workspaceId: true, name: true, cronExpression: true },
      });
      if (!existing) {
        return ApiResponse.apiError("定时任务不存在", 404);
      }
      if (existing.workspaceId !== ctx.workspaceId) {
        return ApiResponse.apiError("无权删除该定时任务", 403);
      }

      const actor = await actorFromSession();

      // 先审计再删除（AGENTS.md §3.5.1 二阶段审计约定）
      await writeAuditLog({
        actor,
        action: AuditAction.SCHEDULE_DELETED,
        targetType: "userSchedule",
        targetId: existing.id,
        detail: `删除定时任务 "${existing.name}"`,
        riskLevel: "high",
        workspaceId: ctx.workspaceId,
        contextSnapshot: {
          name: existing.name,
          cronExpression: existing.cronExpression,
        },
      });

      // 物理删除（AGENTS.md §3.5 维护清理约定：过期数据只允许归档，但用户主动删除可物理删除）
      await prisma.userSchedule.delete({ where: { id } });

      logger.info("[DELETE /api/schedules/[id]] schedule.deleted", {
        scheduleId: id,
        workspaceId: ctx.workspaceId,
        actor,
      });

      return ApiResponse.ok({ deleted: true, id });
    } catch (error) {
      logger.error("[DELETE /api/schedules/[id]] 删除失败", {
        scheduleId: id,
        workspaceId: ctx.workspaceId,
        error: error instanceof Error ? error.message : "未知错误",
      });
      return ApiResponse.apiError(
        error instanceof Error ? error.message : "删除定时任务失败",
        500,
      );
    }
  },
  "MEMBER",
);