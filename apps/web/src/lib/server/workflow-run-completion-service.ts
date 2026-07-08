import { prisma } from "@/lib/prisma";
import { writeAuditLog } from "@/lib/server/audit";
import {
  computeExecutionSummaryAggregates,
  saveExecutionSummaryToMemory,
  storeExecutionSummary,
} from "@/lib/server/execution-summary-store";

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
  };
}

export class WorkflowRunNotFoundError extends Error {
  constructor(id: string) {
    super(`WorkflowRun not found: ${id}`);
    this.name = "WorkflowRunNotFoundError";
  }
}

export async function completeWorkflowRun(
  input: CompleteWorkflowRunInput,
): Promise<CompleteWorkflowRunResult> {
  const { id, workspaceId, summaryText = "任务已完成", outputData = {} } = input;
  const taskId = input.taskId ?? null;
  const agentId = input.agentId ?? null;

  let run = await prisma.workflowRun.findUnique({ where: { runId: id } });
  if (!run) {
    run = await prisma.workflowRun.findUnique({ where: { id } });
  }
  if (!run) {
    throw new WorkflowRunNotFoundError(id);
  }

  await prisma.workflowRun.update({
    where: { id: run.id },
    data: { status: "completed", updatedAt: new Date() },
  });

  const summaryId = `sum-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const aggregates = await computeExecutionSummaryAggregates(workspaceId, id);
  await storeExecutionSummary({
    summaryId,
    taskId: taskId || id,
    workflowRunId: id,
    workspaceId,
    finalStatus: "completed",
    startedAt: run.startedAt || run.createdAt,
    completedAt: new Date(),
    eventCount: aggregates.eventCount,
    receiptHashes: aggregates.receiptHashes,
    version: "1.0.0",
  });

  await saveExecutionSummaryToMemory({
    workspaceId,
    workflowRunId: id,
    taskId,
    agentId,
    summaryText,
    outputData,
  });

  await writeAuditLog({
    workspaceId,
    actor: "system",
    action: "workflow.run.completed",
    targetType: "workflow_run",
    targetId: id,
    detail: `WorkflowRun 完成，摘要已存入记忆体。taskId=${taskId}`,
    riskLevel: "low",
    workflowRunId: id,
  });

  try {
    await prisma.executionEvent.create({
      data: {
        eventId: `evt_complete_${id}_${Date.now()}`,
        taskId: taskId || "",
        workflowRunId: id,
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
    await writeAuditLog({
      workspaceId,
      actor: "system",
      action: "execution.event.write_failed",
      targetType: "workflow_run",
      targetId: id,
      detail: `ExecutionEvent 写入失败: ${e instanceof Error ? e.message : String(e)}`,
      riskLevel: "medium",
      workflowRunId: id,
    });
  }

  return {
    success: true,
    data: {
      workflowRunId: id,
      status: "completed",
      spaceLink: taskId ? `/space/projects/${taskId}` : `/space`,
      memoryStored: true,
    },
  };
}
