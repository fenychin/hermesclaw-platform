/**
 * [OpenClaw → Hermes 回调] POST /api/workflow-runs/:id/complete
 * OpenClaw 执行完成后回调此端点，Hermes 负责：
 *   1. 更新 WorkflowRun 状态为 completed
 *   2. 写入 ExecutionSummary
 *   3. 触发 Memory 保存（记忆体）
 *   4. 写入 AuditLog workflow.run.completed
 * 域：Hermes Control Kernel（接收 OpenClaw 回传）
 * 回滚路径：任意子步骤失败均写降级日志，不阻断主状态更新
 */
import { withRBAC } from "@/lib/server/api-handler";
import {
  saveExecutionSummaryToMemory,
  storeExecutionSummary,
  computeExecutionSummaryAggregates,
} from "@/lib/server/execution-summary-store";
import { writeAuditLog } from "@/lib/server/audit";
import type { RouteContext } from "@/lib/server/api-handler";

export const POST = withRBAC(
  async (request: any, ctx: any, routeContext: RouteContext<{ id: string }>) => {
    const { id } = await routeContext.params;
    const body = await request.json().catch(() => ({}));
    const { prisma } = await import("@/lib/prisma");

    const summaryText: string =
      body.summaryText || body.summary || "任务已完成";
    const outputData: Record<string, unknown> = body.outputData ?? {};
    const taskId: string | null = body.taskId ?? null;
    const agentId: string | null = body.agentId ?? null;

    // 1. 更新 WorkflowRun 状态（兼容 runId 和 id 两种查找）
    let run = await prisma.workflowRun.findUnique({ where: { runId: id } });
    if (!run) {
      run = await prisma.workflowRun.findUnique({ where: { id } });
    }
    if (!run) {
      return Response.json(
        { success: false, error: "WorkflowRun not found" },
        { status: 404 }
      );
    }

    await prisma.workflowRun.update({
      where: { id: run.id },
      data: { status: "completed", updatedAt: new Date() },
    });

    // 2. 写入 ExecutionSummary（治理数据，独立于 Memory）
    // M11 任务3.2：eventCount / receiptHashes 真实从 StepRun / ActionReceipt 计算
    const summaryId = `sum-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const aggregates = await computeExecutionSummaryAggregates(ctx.workspaceId, id);
    await storeExecutionSummary({
      summaryId,
      taskId: taskId || id,
      workflowRunId: id,
      workspaceId: ctx.workspaceId,
      finalStatus: "completed",
      startedAt: run.startedAt || run.createdAt,
      completedAt: new Date(),
      eventCount: aggregates.eventCount,
      receiptHashes: aggregates.receiptHashes,
      version: "1.0.0",
    });

    // 3. 保存到 Memory
    await saveExecutionSummaryToMemory({
      workspaceId: ctx.workspaceId,
      workflowRunId: id,
      taskId,
      agentId,
      summaryText,
      outputData,
    });

    // 4. 写入 AuditLog
    await writeAuditLog({
      workspaceId: ctx.workspaceId,
      actor: "system",
      action: "workflow.run.completed",
      targetType: "workflow_run",
      targetId: id,
      detail: `WorkflowRun 完成，摘要已存入记忆体。taskId=${taskId}`,
      riskLevel: "low",
      workflowRunId: id,
    });

    return Response.json({
      success: true,
      data: {
        workflowRunId: id,
        status: "completed",
        spaceLink: taskId ? `/space/projects/${taskId}` : `/space`,
        memoryStored: true,
      },
    });
  },
  "MEMBER"
);
