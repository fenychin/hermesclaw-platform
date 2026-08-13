import { prisma } from "@/lib/prisma";
import { writeAuditLog } from "@/lib/server/audit";
import {
  computeExecutionSummaryAggregates,
  saveExecutionSummaryToMemory,
  storeExecutionSummary,
} from "@/lib/server/execution-summary-store";
import crypto from "crypto";

export interface CompleteWorkflowRunInput {
  id: string;
  workspaceId: string;
  summaryText?: string;
  outputData?: Record<string, unknown>;
  taskId?: string | null;
  agentId?: string | null;
}

export interface CompleteWorkflowRunResult {
  success: true;
  data: {
    workflowRunId: string;
    status: "completed";
    spaceLink: string;
    memoryStored: true;
    summaryId: string;
    auditId: string;
    traceId: string;
    finalStatus: "completed";
  };
}

export class WorkflowRunNotFoundError extends Error {
  constructor(id: string) {
    super(`WorkflowRun not found: ${id}`);
    this.name = "WorkflowRunNotFoundError";
  }
}

export class WorkflowRunForbiddenError extends Error {
  constructor(id: string, workspaceId: string) {
    super(`WorkflowRun ${id} does not belong to workspace ${workspaceId}`);
    this.name = "WorkflowRunForbiddenError";
  }
}

export class WorkflowRunAlreadyCompletedError extends Error {
  constructor(id: string, status: string) {
    super(`WorkflowRun ${id} is already in terminal state: ${status}`);
    this.name = "WorkflowRunAlreadyCompletedError";
  }
}

export async function completeWorkflowRun(
  input: CompleteWorkflowRunInput,
): Promise<CompleteWorkflowRunResult> {
  const { id, workspaceId, summaryText = "任务已完成", outputData = {} } = input;
  const taskId = input.taskId ?? null;
  const agentId = input.agentId ?? null;
  const traceId = `trace-complete-${id}-${crypto.randomUUID().slice(0, 8)}`;

  // 1. 查找 WorkflowRun（先 runId 后 id）
  let run = await prisma.workflowRun.findUnique({ where: { runId: id } });
  if (!run) {
    run = await prisma.workflowRun.findUnique({ where: { id } });
  }
  if (!run) {
    throw new WorkflowRunNotFoundError(id);
  }

  // P1-2: workspace 归属校验 — 跨 workspace 返回 403
  if (run.workspaceId !== workspaceId) {
    await writeAuditLog({
      workspaceId,
      actor: "system",
      action: "workflow.run.complete_forbidden",
      targetType: "workflow_run",
      targetId: id,
      detail: `跨 workspace 完成请求被拒绝: run.workspaceId=${run.workspaceId}, request.workspaceId=${workspaceId}`,
      riskLevel: "high",
      workflowRunId: run.runId,
      traceId,
    });
    throw new WorkflowRunForbiddenError(id, workspaceId);
  }

  // P1-2: 终态幂等 — 已终态的 run 不重复完成
  if (run.status === "completed" || run.status === "failed" || run.status === "cancelled") {
    // 查找已有 summary
    const existingSummary = await prisma.executionSummary.findFirst({
      where: { workflowRunId: run.runId },
      select: { summaryId: true, finalStatus: true },
    });
    return {
      success: true,
      data: {
        workflowRunId: run.runId,
        status: existingSummary?.finalStatus as "completed" || (run.status as "completed"),
        spaceLink: taskId ? `/space/projects/${taskId}` : `/space`,
        memoryStored: true,
        summaryId: existingSummary?.summaryId ?? "",
        auditId: "",
        traceId,
        finalStatus: (existingSummary?.finalStatus as "completed") || (run.status as "completed"),
      },
    };
  }

  // 2. 更新 WorkflowRun 状态为 completed
  await prisma.workflowRun.update({
    where: { id: run.id },
    data: { status: "completed", updatedAt: new Date(), completedAt: new Date() },
  });

  // 3. 生成 ExecutionSummary
  const summaryId = `sum-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  const aggregates = await computeExecutionSummaryAggregates(workspaceId, run.runId);

  // P1-2: ExecutionEvent 写入在 summary 之前，失败时不假完成
  let eventWriteFailed = false;
  try {
    await prisma.executionEvent.create({
      data: {
        eventId: `evt_complete_${run.runId}_${Date.now()}`,
        taskId: taskId || "",
        workflowRunId: run.runId,
        runtimeId: "openclaw-callback",
        eventType: "run.completed",
        status: "completed",
        timestamp: new Date(),
        payload: { summaryText, source: "openclaw-callback", outputKeys: Object.keys(outputData) },
        version: "1.0",
        workspaceId,
      },
    });
  } catch (e) {
    eventWriteFailed = true;
    await writeAuditLog({
      workspaceId,
      actor: "system",
      action: "execution.event.write_failed",
      targetType: "workflow_run",
      targetId: run.runId,
      detail: `ExecutionEvent 写入失败，run 不标记 completed: ${e instanceof Error ? e.message : String(e)}`,
      riskLevel: "high",
      workflowRunId: run.runId,
      traceId,
    });
    // P1-2: ExecutionEvent 写入失败 → run 进入 failed 状态，不假完成
    await prisma.workflowRun.update({
      where: { id: run.id },
      data: { status: "failed", errorMessage: `ExecutionEvent write failed: ${e instanceof Error ? e.message : String(e)}`, updatedAt: new Date() },
    });
    throw new Error(`ExecutionEvent write failed, run marked as failed: ${e instanceof Error ? e.message : String(e)}`);
  }

  // 4. 存储 ExecutionSummary
  try {
    await storeExecutionSummary({
      summaryId,
      taskId: taskId || run.runId,
      workflowRunId: run.runId,
      workspaceId,
      finalStatus: "completed",
      startedAt: run.startedAt || run.createdAt,
      completedAt: new Date(),
      eventCount: aggregates.eventCount,
      receiptHashes: aggregates.receiptHashes,
      version: "1.0.0",
    });
  } catch (e) {
    // P1-2: Summary 写入失败 → run 不假完成
    await writeAuditLog({
      workspaceId,
      actor: "system",
      action: "execution.summary.write_failed",
      targetType: "workflow_run",
      targetId: run.runId,
      detail: `ExecutionSummary 写入失败: ${e instanceof Error ? e.message : String(e)}`,
      riskLevel: "high",
      workflowRunId: run.runId,
      traceId,
    });
    await prisma.workflowRun.update({
      where: { id: run.id },
      data: { status: "failed", errorMessage: `ExecutionSummary write failed: ${e instanceof Error ? e.message : String(e)}`, updatedAt: new Date() },
    });
    throw new Error(`ExecutionSummary write failed, run marked as failed: ${e instanceof Error ? e.message : String(e)}`);
  }

  // 5. 存入记忆体
  await saveExecutionSummaryToMemory({
    workspaceId,
    workflowRunId: run.runId,
    taskId,
    agentId,
    summaryText,
    outputData,
  });

  // 6. 写审计
  await writeAuditLog({
    workspaceId,
    actor: "system",
    action: "workflow.run.completed",
    targetType: "workflow_run",
    targetId: run.runId,
    detail: `WorkflowRun 完成，摘要已存入记忆体。taskId=${taskId}, summaryId=${summaryId}`,
    riskLevel: "low",
    workflowRunId: run.runId,
    traceId,
    contextSnapshot: { summaryId, eventCount: aggregates.eventCount },
  });

  return {
    success: true,
    data: {
      workflowRunId: run.runId,
      status: "completed",
      spaceLink: taskId ? `/space/projects/${taskId}` : `/space`,
      memoryStored: true,
      summaryId,
      auditId: traceId,
      traceId,
      finalStatus: "completed",
    },
  };
}
