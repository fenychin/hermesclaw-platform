/**
 * POST /api/schedules/[id]/trigger — 手动触发定时任务
 *
 * 三域归属：Hermes Control Kernel（触发入口）+ OpenClaw Execution Runtime（执行）
 *
 * 安全约束：
 *   - 最低角色 MEMBER
 *   - RBAC + workspaceId 归属校验
 *   - 需 checkConfirmValue 二次确认（body.confirm=true）
 *   - 高危（L3+）模板需额外审批门禁（Phase 3 接入）
 *   - 审计：schedule.execution.triggered（triggerType=manual）
 */
import { prisma } from "@/lib/prisma";
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import { writeAuditLog, actorFromSession } from "@/lib/server/audit";
import { checkConfirmValue } from "@/lib/server/guardrail";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const POST = withRBAC(
  async (req, ctx, routeContext: { params: Promise<{ id: string }> }) => {
    const { id } = await routeContext.params;
    if (!id) return ApiResponse.apiError("缺少定时任务 ID", 400);

    try {
      const body = await req.json().catch(() => ({}));
      const { confirm } = body;

      // 二次确认
      const guard = await checkConfirmValue(
        confirm,
        "手动触发定时任务需二次确认（body.confirm=true）",
      );
      if (!guard.ok) {
        return ApiResponse.apiError("手动触发需二次确认", 400);
      }

      // 校验归属
      const schedule = await prisma.userSchedule.findUnique({
        where: { id },
        select: { id: true, workspaceId: true, name: true, enabled: true, targetWorkflowTemplateId: true },
      });
      if (!schedule) {
        return ApiResponse.apiError("定时任务不存在", 404);
      }
      if (schedule.workspaceId !== ctx.workspaceId) {
        return ApiResponse.apiError("无权触发该定时任务", 403);
      }

      const actor = await actorFromSession();
      const now = new Date();

      // 创建执行记录（手动触发）
      const execution = await prisma.scheduleExecution.create({
        data: {
          scheduleId: schedule.id,
          workspaceId: ctx.workspaceId,
          status: "running",
          triggerType: "manual",
        },
      });

      // 审计：开始手动触发
      await writeAuditLog({
        actor,
        action: "schedule.execution.triggered",
        targetType: "userSchedule",
        targetId: schedule.id,
        detail: `手动触发定时任务 "${schedule.name}"`,
        riskLevel: "medium",
        workspaceId: ctx.workspaceId,
        contextSnapshot: {
          executionId: execution.id,
          triggerType: "manual",
        },
      });

      // TODO Phase 3：若有 targetWorkflowTemplateId，启动 WorkflowRun
      // 当前 Phase 2 仅记录执行（不实际启动 WorkflowRun）

      // 更新 schedule.lastRunAt
      await prisma.userSchedule.update({
        where: { id: schedule.id },
        data: { lastRunAt: now },
      });

      // Phase 3：若有 targetWorkflowTemplateId，启动 WorkflowRun
      let workflowRunId: string | null = null;
      if (schedule.targetWorkflowTemplateId) {
        try {
          const { startWorkflowRun } = await import("@/lib/server/workflow/runtime-engine");
          const run = await startWorkflowRun({
            workflowId: schedule.targetWorkflowTemplateId,
            workspaceId: ctx.workspaceId,
            triggeredBy: actor,
            triggerType: "manual",
          });
          workflowRunId = run?.runId ?? null;
        } catch (wfErr: any) {
          await prisma.scheduleExecution.update({
            where: { id: execution.id },
            data: {
              status: "failed",
              finishedAt: new Date(),
              errorMessage: `WorkflowRun 启动失败：${wfErr?.message ?? "未知错误"}`,
            },
          });
          return ApiResponse.apiError(
            `WorkflowRun 启动失败：${wfErr?.message ?? "未知错误"}`,
            500,
          );
        }
      }

      // 标记成功
      await prisma.scheduleExecution.update({
        where: { id: execution.id },
        data: {
          status: "success",
          finishedAt: new Date(),
          ...(workflowRunId ? { workflowRunId } : {}),
        },
      });

      await writeAuditLog({
        actor,
        action: "schedule.execution.completed",
        targetType: "userSchedule",
        targetId: schedule.id,
        detail: `手动触发定时任务 "${schedule.name}" 执行完成${workflowRunId ? `（WorkflowRun: ${workflowRunId}）` : ""}`,
        riskLevel: "low",
        workspaceId: ctx.workspaceId,
        contextSnapshot: {
          executionId: execution.id,
          triggerType: "manual",
        },
        ...(workflowRunId ? { workflowRunId } : {}),
      });

      return ApiResponse.ok({
        executionId: execution.id,
        scheduleId: schedule.id,
        status: "success",
        triggeredAt: now.toISOString(),
        ...(workflowRunId ? { workflowRunId } : {}),
      });
    } catch (error) {
      logger.error("[POST /api/schedules/[id]/trigger] 触发失败", {
        scheduleId: id,
        workspaceId: ctx.workspaceId,
        error: error instanceof Error ? error.message : "未知错误",
      });
      return ApiResponse.apiError(
        error instanceof Error ? error.message : "触发定时任务失败",
        500,
      );
    }
  },
  "MEMBER",
);
