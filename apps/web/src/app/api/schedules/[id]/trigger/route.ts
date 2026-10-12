/**
 * POST /api/schedules/[id]/trigger — 手动触发定时任务
 *
 * 三域归属：Hermes Control Kernel（触发入口）+ OpenClaw Execution Runtime（执行）
 *
 * 安全约束：
 *   - 最低角色 MEMBER
 *   - RBAC + workspaceId 归属校验
 *   - 需 checkConfirmValue 二次确认（body.confirm=true）
 *   - P1-2 自动化门禁（checkAutomationGate L2/medium）
 *   - 审计：schedule.execution.triggered / completed
 *
 * v3.00.23 重构：业务执行委托给 user-cron-runner.executeScheduleTaskBusinessLogic，
 * 与 cron 定时路径完全同源（research-service 主路径 + brandKeywords + maxTokens 4000）。
 * 此前本路由内联一份旧实现（multiSearch(3 引擎) + callLlmText(maxTokens 800)，
 * 无 research-service、不读 brandKeywords），双轨漂移导致手动触发只产出
 * 33 字节兜底文案（2026-09-10 用户实测事故）。
 */
import { prisma } from "@/lib/prisma";
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import { writeAuditLog, actorFromSession } from "@/lib/server/audit";
import { AuditAction } from "@orrix/agent-os/event-contracts";
import { checkConfirmValue, checkAutomationGate } from "@/lib/server/guardrail";
import { logger } from "@/lib/logger";
import {
  executeScheduleTaskBusinessLogic,
  notifyTaskResult,
} from "@/lib/server/scheduler/user-cron-runner";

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

      // 校验归属（字段与 cron 主查询 select 对齐，保证两条入口执行上下文一致）
      const schedule = await prisma.userSchedule.findUnique({
        where: { id },
        select: {
          id: true,
          workspaceId: true,
          name: true,
          description: true,
          targetWorkflowTemplateId: true,
          templateId: true,
          notifyChannels: true,
          brandKeywords: true,
        },
      });
      if (!schedule) {
        return ApiResponse.apiError("定时任务不存在", 404);
      }
      if (schedule.workspaceId !== ctx.workspaceId) {
        return ApiResponse.apiError("无权触发该定时任务", 403);
      }

      // P1-2 修复：审批门禁 — 手动触发定时任务必须过自动化门禁
      const autoGate = await checkAutomationGate({
        automationLevel: 'L2',
        riskLevel: 'medium',
        confirmed: confirm === true,
        actionName: `手动触发定时任务: ${schedule?.name ?? id}`,
      });
      if (!autoGate.ok) return autoGate.response;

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
        action: AuditAction.SCHEDULE_EXECUTION_TRIGGERED,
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

      // 更新 schedule.lastRunAt
      await prisma.userSchedule.update({
        where: { id: schedule.id },
        data: { lastRunAt: now },
      });

      // 业务执行：与 cron 定时路径共用同一实现（research-service → multiSearch → Tavily/DDG 降级链）
      const { workflowRunId, executionOutput } = await executeScheduleTaskBusinessLogic(
        schedule,
        { executionId: execution.id, triggeredBy: actor, triggerType: "manual" },
      );

      // 标记成功
      await prisma.scheduleExecution.update({
        where: { id: execution.id },
        data: {
          status: "success",
          finishedAt: new Date(),
          lastHeartbeatAt: new Date(),
          ...(workflowRunId ? { workflowRunId } : {}),
          ...(executionOutput ? { output: executionOutput } : {}),
        },
      });

      // P2-3 修复：写入 ExecutionEvent（AGENTS.md §3.2）
      try {
        const { randomUUID } = await import("crypto");
        await prisma.executionEvent.create({
          data: {
            eventId: `evt-${randomUUID()}`,
            taskId: `schedule-${schedule.id}`,
            workflowRunId: workflowRunId || `schedule-wf-${schedule.id}`,
            runtimeId: "hermes-scheduler",
            eventType: "schedule.execution.completed",
            status: "completed",
            timestamp: new Date(),
            payload: {
              scheduleId: schedule.id,
              scheduleName: schedule.name,
              triggerType: "manual",
              executionId: execution.id,
              hasOutput: !!executionOutput,
              hasWorkflowRun: !!workflowRunId,
            },
            version: "1.0",
            workspaceId: ctx.workspaceId,
          },
        });
      } catch (evtErr) {
        logger.warn("[trigger] ExecutionEvent 写入失败", { scheduleId: id, error: evtErr instanceof Error ? evtErr.message : String(evtErr) });
      }

      await writeAuditLog({
        actor,
        action: AuditAction.SCHEDULE_EXECUTION_COMPLETED,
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

      // 与 cron 定时路径对齐：手动触发同样发送任务结果通知（全文报告卡片 → 飞书/邮件/webhook）。
      // fire-and-forget，失败不阻塞主流程（内部已有 try/catch + 日志）。
      void notifyTaskResult({
        workspaceId: ctx.workspaceId,
        taskName: schedule.name,
        taskDescription: schedule.description,
        status: "success",
        output: executionOutput,
        scheduleId: schedule.id,
        executionId: execution.id,
        notifyChannels: schedule.notifyChannels,
      }).catch((err: unknown) => {
        logger.warn("[trigger] 多通道通知失败", {
          scheduleId: schedule.id,
          error: err instanceof Error ? err.message : String(err),
        });
      });

      return ApiResponse.ok({
        executionId: execution.id,
        scheduleId: schedule.id,
        status: "success",
        triggeredAt: now.toISOString(),
        ...(workflowRunId ? { workflowRunId } : {}),
        ...(executionOutput ? { output: executionOutput } : {}),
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
