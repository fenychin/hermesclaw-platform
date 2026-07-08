import { prisma } from "@/lib/prisma";
import { writeAuditLog } from "@/lib/server/audit";
import {
  createApprovalCheckpoint,
  HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS,
} from "@/lib/server/approval";
import { executeRollback } from "@/lib/server/rollback";

export interface ManualRollbackInput {
  canaryId: string;
  workspaceId: string;
  reason: string;
  triggeredBy?: string;
}

export interface ManualRollbackResult {
  success: true;
  data: Awaited<ReturnType<typeof executeRollback>>;
}

export class RollbackValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RollbackValidationError";
  }
}

export async function triggerManualRollback(
  input: ManualRollbackInput,
): Promise<ManualRollbackResult> {
  const { canaryId, workspaceId, reason, triggeredBy } = input;

  if (!canaryId || !reason) {
    throw new RollbackValidationError("缺少必要字段");
  }

  const actor = triggeredBy || "system";

  const canary = await prisma.harnessCanary.findUnique({ where: { canaryId } });
  let workflowRunId: string | undefined;
  if (canary) {
    const cp = await prisma.approvalCheckpoint.findFirst({
      where: { proposalId: canary.proposalId, workspaceId },
      select: { workflowRunId: true },
      orderBy: { requestedAt: "desc" },
    });
    workflowRunId = cp?.workflowRunId ?? undefined;
  }

  const checkpoint = await createApprovalCheckpoint({
    taskId: `rollback-${canaryId}`,
    workspaceId,
    workflowRunId,
    triggerReason: "manual.escalation",
    riskLevel: "high",
    automationLevel: "L3",
    actionSummary: `手动回滚 Canary: ${canaryId}，原因: ${reason}`,
    inputSnapshot: { canaryId, reason, triggeredBy: actor },
    policySnapshotVersion: "v1.0.0",
    expiresAt: new Date(Date.now() + HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS),
    creator: actor,
  });

  const rollback = await executeRollback({
    canaryId,
    workspaceId,
    reason,
    triggerType: "manual",
    triggeredBy: actor,
  });

  try {
    await prisma.executionEvent.create({
      data: {
        eventId: `evt_rollback_${canaryId}_${Date.now()}`,
        taskId: `rollback-${canaryId}`,
        workflowRunId: workflowRunId ?? "",
        runtimeId: "hermes-rollback",
        eventType: "run.rollback",
        status: "completed",
        timestamp: new Date(),
        payload: { canaryId, rollbackId: rollback.rollbackId, reason, checkpointId: checkpoint.checkpointId },
        version: "1.0",
        workspaceId,
      },
    });
  } catch (e) {
    await writeAuditLog({
      workspaceId,
      actor,
      action: "execution.event.write_failed",
      targetType: "canary",
      targetId: canaryId,
      detail: `回滚 ExecutionEvent 写入失败: ${e instanceof Error ? e.message : String(e)}`,
      riskLevel: "medium",
      workflowRunId,
    });
  }

  return { success: true, data: rollback };
}

export { listRollbacks, formatRollbackError } from "@/lib/server/rollback";
export type { RollbackStatus } from "@/lib/server/rollback";
