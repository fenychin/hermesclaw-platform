import { prisma } from "@/lib/prisma";
import { writeAuditLog } from "@/lib/server/audit";
import { ApprovalTriggerReason } from "@orrix/agent-os/event-contracts";
import {
  createApprovalCheckpoint,
  HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS,
} from "@/lib/server/approval";
import { executeRollback } from "@/lib/server/rollback";
import { getWorkspaceActivePolicySnapshotVersion, PolicySnapshotMissingError } from "@/lib/server/policy-snapshot-service";
import { resolveWorkflowRunId } from "@/lib/server/workflow-run-resolver";

export interface ManualRollbackInput {
  /** Canary ID（与 snapshotId 二选一） */
  canaryId?: string;
  /** Snapshot ID（与 canaryId 二选一；后端自动查询关联 canary） */
  snapshotId?: string;
  workspaceId: string;
  reason: string;
  triggeredBy?: string;
}

export type ManualRollbackResult =
  | {
      success: true;
      status: "pending_approval";
      checkpointId: string;
      message: string;
    }
  | {
      success: true;
      status: "executed";
      data: Awaited<ReturnType<typeof executeRollback>>;
      checkpointId: string;
    };

export class RollbackValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RollbackValidationError";
  }
}

/**
 * P1-3 修复：Rollback 必须有审批与 OpenClaw rollback 事件
 *
 * 流程:
 * 1. 查找已有 pending checkpoint → 返回 pending_approval
 * 2. 查找已有 approved checkpoint → 执行 rollback
 * 3. 无 checkpoint → 创建 pending checkpoint，返回 pending_approval
 * 4. rejected/expired checkpoint → 创建新 pending checkpoint
 */
export async function triggerManualRollback(
  input: ManualRollbackInput,
): Promise<ManualRollbackResult> {
  const { canaryId: rawCanaryId, snapshotId, workspaceId, reason, triggeredBy } = input;

  // B10 修复：支持 snapshotId 入参，自动查询关联 canaryId
  let canaryId = rawCanaryId;
  if (!canaryId) {
    if (!snapshotId) {
      throw new RollbackValidationError("缺少 canaryId 或 snapshotId");
    }
    const canaryBySnapshot = await prisma.harnessCanary.findFirst({
      where: { snapshotId, workspaceId },
      orderBy: { startedAt: "desc" },
    });
    if (!canaryBySnapshot) {
      throw new RollbackValidationError(
        `Snapshot ${snapshotId} 无关联的 Canary，无法回滚（仅 Canary 灰度中的快照可回滚）`,
      );
    }
    canaryId = canaryBySnapshot.canaryId;
  }

  if (!reason) {
    throw new RollbackValidationError("缺少必要字段");
  }

  const actor = triggeredBy || "system";

  // P1-6: 从共享服务获取真实 policy snapshot version
  let policySnapshotVersion: string;
  try {
    policySnapshotVersion = await getWorkspaceActivePolicySnapshotVersion(workspaceId);
  } catch (err) {
    if (err instanceof PolicySnapshotMissingError) {
      throw new RollbackValidationError(`无 active policy snapshot，无法发起回滚: ${err.message}`);
    }
    throw new RollbackValidationError(`策略快照读取失败: ${err instanceof Error ? err.message : String(err)}`);
  }

  // 校验 canary 存在且 workspace 归属
  const canary = await prisma.harnessCanary.findUnique({ where: { canaryId } });
  if (!canary) {
    throw new RollbackValidationError(`Canary not found: ${canaryId}`);
  }
  if (canary.workspaceId !== workspaceId) {
    throw new RollbackValidationError("跨 workspace 回滚被拒绝");
  }

  // P1-9: 使用 resolveWorkflowRunId 获取 workflowRunId
  const workflowRunId = await resolveWorkflowRunId({
    proposalId: canary.proposalId,
    workspaceId,
    context: `manual.rollback (canaryId: ${canaryId})`,
    actor,
    createGovernanceRunIfMissing: true,
  });

  // 检查是否已有 rollback 审批
  const existingCheckpoint = await prisma.approvalCheckpoint.findFirst({
    where: {
      taskId: `rollback-${canaryId}`,
      workspaceId,
    },
    orderBy: { requestedAt: "desc" },
  });

  if (existingCheckpoint) {
    if (existingCheckpoint.decision === "pending") {
      // 已有 pending 审批 — 幂等返回
      return {
        success: true,
        status: "pending_approval",
        checkpointId: existingCheckpoint.checkpointId,
        message: `回滚审批已创建，等待审批 (checkpointId: ${existingCheckpoint.checkpointId})`,
      };
    }

    if (existingCheckpoint.decision === "approved") {
      // 审批已通过 — 执行回滚
      const rollback = await executeRollback({
        canaryId,
        workspaceId,
        reason,
        triggerType: "manual",
        triggeredBy: actor,
      });

      // 写 ExecutionEvent
      try {
        await prisma.executionEvent.create({
          data: {
            eventId: `evt_rollback_${canaryId}_${Date.now()}`,
            taskId: `rollback-${canaryId}`,
            workflowRunId,
            runtimeId: "hermes-rollback",
            eventType: "run.rollback",
            status: "completed",
            timestamp: new Date(),
            payload: {
              canaryId,
              rollbackId: rollback.rollbackId,
              reason,
              checkpointId: existingCheckpoint.checkpointId,
            },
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

      return {
        success: true,
        status: "executed",
        data: rollback,
        checkpointId: existingCheckpoint.checkpointId,
      };
    }

    // rejected / expired — 创建新 checkpoint
  }

  // 创建 pending ApprovalCheckpoint（不执行 rollback）
  const checkpoint = await createApprovalCheckpoint({
    taskId: `rollback-${canaryId}`,
    workspaceId,
    workflowRunId,
    triggerReason: ApprovalTriggerReason.MANUAL_ESCALATION,
    riskLevel: "high",
    automationLevel: "L3",
    actionSummary: `手动回滚 Canary: ${canaryId}，原因: ${reason}`,
    inputSnapshot: { canaryId, reason, triggeredBy: actor },
    policySnapshotVersion,
    expiresAt: new Date(Date.now() + HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS),
    creator: actor,
  });

  await writeAuditLog({
    actor,
    action: "harness.rollback.approval_requested",
    targetType: "canary",
    targetId: canaryId,
    detail: `回滚审批已创建 (checkpointId: ${checkpoint.checkpointId})。审批前不执行回滚。`,
    riskLevel: "high",
    workspaceId,
    workflowRunId,
    contextSnapshot: {
      canaryId,
      checkpointId: checkpoint.checkpointId,
      reason,
      policySnapshotVersion,
    },
  });

  return {
    success: true,
    status: "pending_approval",
    checkpointId: checkpoint.checkpointId,
    message: `回滚审批已创建，等待审批 (checkpointId: ${checkpoint.checkpointId})`,
  };
}

export { listRollbacks, formatRollbackError } from "@/lib/server/rollback";
export type { RollbackStatus } from "@/lib/server/rollback";
