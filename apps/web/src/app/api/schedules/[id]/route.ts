/**
 * PATCH /api/schedules/[id] — 更新定时任务（启用/停用/编辑）
 *
 * 三域归属：Hermes Control Kernel（用户级定时任务管理）
 *
 * 安全约束：
 * - 最低角色 MEMBER，需 RBAC + workspaceId 归属校验
 * - 启用/停用需 checkConfirmValue 二次确认（body.confirm=true）
 * - 写操作写 AuditLog（schedule.enabled / schedule.disabled / schedule.updated）
 */
import { prisma } from "@/lib/prisma";
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import { writeAuditLog, actorFromSession } from "@/lib/server/audit";
import { checkConfirmValue } from "@/lib/server/guardrail";
import { logger } from "@/lib/logger";

export const PATCH = withRBAC(
  async (req, ctx, routeContext: { params: Promise<{ id: string }> }) => {
    const { id } = await routeContext.params;
    if (!id) return ApiResponse.apiError("缺少定时任务 ID", 400);

    try {
      const body = await req.json();
      const { name, cronExpression, enabled, confirm } = body;

      // 二次确认
      const guard = await checkConfirmValue(
        confirm,
        "修改定时任务需二次确认（body.confirm=true）",
      );
      if (!guard.ok) {
        return ApiResponse.apiError(guard.reason ?? "需要确认", 400);
      }

      // 校验归属
      const existing = await prisma.userSchedule.findUnique({
        where: { id },
        select: { id: true, workspaceId: true, name: true, enabled: true },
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
      if (cronExpression !== undefined) updateData.cronExpression = cronExpression;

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