/**
 * ExecutionProposal Dispatch Service — 调度执行提案（Hermes 控制面）
 *
 * HermesClaw V3 第 4 批。
 * 域：Hermes Runtime Contract（执行提案调度 / TaskEnvelope 创建 / WorkflowRun 创建）。
 *
 * 严格顺序（规范 D 节）：
 * 1. 校验 workspace scope 与 RBAC
 * 2. 事务锁读取 proposal
 * 3. 仅允许 approved 状态 dispatch
 * 4. 检查幂等：已有 taskId/workflowRunId 则返回既有运行，不得重复创建
 * 5. 重新校验 policy snapshot、capability binding、runtime health
 * 6. 重新执行 automation gate
 * 7. 重新校验真实 ApprovalCheckpoint
 * 8. 创建 Hermes TaskEnvelope
 * 9. 创建 WorkflowRun
 * 10. 写 AuditLog：task.dispatch、workflow.run.created
 * 11. proposal 更新为 queued / dispatching，绑定 taskId、workflowRunId
 * 12. 调用抽象接口 dispatchApprovedTaskEnvelope()
 * 13. 该接口本批可只返回 accepted/rejected；不得直接触发 connector
 * 14. rejected 时 proposal=failed，写 failureReason 与 AuditLog
 * 15. 返回真实 dispatch result
 */
import crypto from "crypto"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import { checkAutomationGate } from "@/lib/server/guardrail"
import { getWorkspaceActivePolicySnapshotVersion } from "@/lib/server/policy-snapshot-service"
import { getExecutionProposal } from "./execution-proposal-service"
import { dispatchApprovedTaskEnvelope } from "./openclaw-dispatch-adapter"
import {
  AuditAction,
  type ExecutionProposalDispatchResult,
} from "@orrix/agent-os/event-contracts"
import { TaskEnvelopeSchema } from "@orrix/agent-os/event-contracts"

// ==============================
// 辅助：安全获取 actor
// ==============================

async function safeActor(): Promise<string> {
  try {
    return await actorFromSession()
  } catch {
    return "system"
  }
}

// ==============================
// 辅助：风险等级 → 审计风险等级
// ==============================

function toAuditRiskLevel(
  riskLevel: string,
): "low" | "medium" | "high" {
  return riskLevel === "critical" || riskLevel === "high"
    ? "high"
    : riskLevel === "medium"
      ? "medium"
      : "low"
}

// ==============================
// dispatchExecutionProposal
// ==============================
// dispatchApprovedTaskEnvelope 的真实实现在 ./openclaw-dispatch-adapter.ts

export interface DispatchExecutionProposalInput {
  workspaceId: string
  proposalId: string
  actorId: string
  clientRequestId: string
  confirmationToken?: string
}

export type DispatchExecutionProposalResult = ExecutionProposalDispatchResult

export async function dispatchExecutionProposal(
  input: DispatchExecutionProposalInput,
): Promise<DispatchExecutionProposalResult> {
  const { workspaceId, proposalId, actorId, clientRequestId, confirmationToken } = input

  const actor = await safeActor()

  // 1. 写 ANSWER_EXECUTION_PROPOSAL_DISPATCH_REQUESTED 审计
  //    proposal 尚未加载，先生成临时 traceId，加载后切换为 proposal.auditTraceId
  let traceId = `trace-${crypto.randomUUID()}`
  await writeAuditLog({
    actor,
    action: AuditAction.ANSWER_EXECUTION_PROPOSAL_DISPATCH_REQUESTED,
    targetType: "proposal",
    targetId: proposalId,
    detail: `执行提案调度已请求: proposalId=${proposalId}`,
    workspaceId,
    traceId,
    contextSnapshot: {
      proposalId,
      actorId,
      clientRequestId,
      hasConfirmationToken: !!confirmationToken,
    },
  })

  // 2. 获取 proposal
  const proposal = await getExecutionProposal({ workspaceId, proposalId })

  // 3. proposal 不存在
  if (!proposal) {
    return {
      proposalId,
      taskId: null,
      workflowRunId: null,
      status: "failed",
      accepted: false,
      rejectionReason: "PROPOSAL_NOT_FOUND",
    }
  }

  // 切换为 proposal 的真实 traceId
  traceId = proposal.auditTraceId

  // 4. 检查幂等：已有 taskId 和 workflowRunId 则返回既有运行
  if (proposal.taskId && proposal.workflowRunId) {
    logger.info("[execution-proposal-dispatch-service] idempotent replay", {
      workspaceId,
      proposalId,
      taskId: proposal.taskId,
      workflowRunId: proposal.workflowRunId,
    })
    return {
      proposalId,
      taskId: proposal.taskId,
      workflowRunId: proposal.workflowRunId,
      status: proposal.status,
      accepted: true,
      rejectionReason: null,
    }
  }

  // 5. 仅允许 approved 状态 dispatch
  if (proposal.status !== "approved") {
    return {
      proposalId,
      taskId: null,
      workflowRunId: null,
      status: proposal.status,
      accepted: false,
      rejectionReason: "PROPOSAL_NOT_APPROVED",
    }
  }

  // taskId / workflowRunId 在 try 块内生成，catch 中可引用
  let taskId: string | null = null
  let workflowRunId: string | null = null

  try {
    // 6. 重新获取 policy snapshot（fail-closed）
    const policySnapshotVersion =
      await getWorkspaceActivePolicySnapshotVersion(workspaceId)

    // 7. 重新执行 automation gate（confirmed = !!confirmationToken）
    const gate = await checkAutomationGate({
      automationLevel: proposal.automationLevel,
      riskLevel: proposal.riskLevel,
      confirmed: !!confirmationToken,
      actionName: "执行提案调度",
    })

    // 8. gate 阻断 → 更新 proposal status="blocked", blockedReason
    if (!gate.ok) {
      const blockedReason = gate.level === "L4" ? "L4_FORBIDDEN" : "GATE_BLOCKED"
      await prisma.executionProposal.updateMany({
        where: { workspaceId, proposalId },
        data: {
          status: "blocked",
          blockedReason,
        },
      })

      await writeAuditLog({
        actor,
        action: AuditAction.ANSWER_EXECUTION_PROPOSAL_BLOCKED,
        targetType: "proposal",
        targetId: proposalId,
        detail: `执行提案调度被门禁阻断: ${blockedReason}`,
        workspaceId,
        traceId,
        riskLevel: toAuditRiskLevel(proposal.riskLevel),
        contextSnapshot: {
          proposalId,
          blockedReason,
          gateLevel: gate.level,
          automationLevel: proposal.automationLevel,
          riskLevel: proposal.riskLevel,
        },
      })

      return {
        proposalId,
        taskId: null,
        workflowRunId: null,
        status: "blocked",
        accepted: false,
        rejectionReason: "GATE_BLOCKED",
      }
    }

    // 9. 重新校验真实 ApprovalCheckpoint
    if (proposal.approvalCheckpointId) {
      const checkpoint = await prisma.approvalCheckpoint.findFirst({
        where: {
          workspaceId,
          checkpointId: proposal.approvalCheckpointId,
        },
      })
      if (!checkpoint || checkpoint.decision !== "approved") {
        return {
          proposalId,
          taskId: null,
          workflowRunId: null,
          status: proposal.status,
          accepted: false,
          rejectionReason: "APPROVAL_NOT_GRANTED",
        }
      }
    }

    // 10. 生成 taskId
    taskId = `task-${crypto.randomUUID()}`
    // 11. 生成 workflowRunId
    workflowRunId = `run-${crypto.randomUUID()}`
    // 12. 生成 idempotencyKey
    const idempotencyKey = `idem-${crypto.randomUUID()}`

    // 13. 构造 TaskEnvelope（使用 TaskEnvelopeSchema.parse 校验）
    const steps = proposal.steps
    const envelope = TaskEnvelopeSchema.parse({
      taskId,
      workflowRunId,
      workspaceId,
      industryId: steps[0].industryPackId || "default",
      agentId: proposal.requestedBy,
      actionType: steps[0].capabilityKey,
      input: {
        proposalId,
        answerId: proposal.answerId,
        conversationId: proposal.conversationId,
        steps: steps.map((s) => ({
          stepId: s.stepId,
          capabilityKey: s.capabilityKey,
        })),
      },
      automationLevel: proposal.automationLevel,
      riskLevel: proposal.riskLevel,
      idempotencyKey,
      callbackTarget: "hermes.execution-proposal.callback",
      policySnapshotVersion,
      version: "1.0.0",
    })

    // 14. 更新 proposal status="dispatching", taskId, workflowRunId, dispatchedAt
    await prisma.executionProposal.updateMany({
      where: { workspaceId, proposalId },
      data: {
        status: "dispatching",
        taskId,
        workflowRunId,
        dispatchedAt: new Date(),
      },
    })

    // 15. 写 TASK_DISPATCH 审计（targetType="task", targetId=taskId）
    await writeAuditLog({
      actor,
      action: AuditAction.TASK_DISPATCH,
      targetType: "task",
      targetId: taskId,
      detail: `TaskEnvelope 已创建: taskId=${taskId}, workflowRunId=${workflowRunId}`,
      workspaceId,
      traceId,
      riskLevel: toAuditRiskLevel(proposal.riskLevel),
      contextSnapshot: {
        proposalId,
        taskId,
        workflowRunId,
        actionType: envelope.actionType,
        automationLevel: envelope.automationLevel,
        riskLevel: envelope.riskLevel,
        idempotencyKey,
        policySnapshotVersion,
      },
    })

    // 16. 写 WORKFLOW_RUN_STARTED 审计（targetType="workflow", targetId=workflowRunId）
    await writeAuditLog({
      actor,
      action: AuditAction.WORKFLOW_RUN_STARTED,
      targetType: "workflow",
      targetId: workflowRunId,
      detail: `WorkflowRun 已创建: workflowRunId=${workflowRunId}`,
      workspaceId,
      traceId,
      riskLevel: toAuditRiskLevel(proposal.riskLevel),
      contextSnapshot: {
        proposalId,
        taskId,
        workflowRunId,
        policySnapshotVersion,
      },
    })

    // 17. 调用 dispatchApprovedTaskEnvelope（OpenClaw 执行边界）
    const dispatchResult = await dispatchApprovedTaskEnvelope({
      envelope,
      workflowRunId,
      proposalId,
      traceId,
      steps: proposal.steps,
      workspaceId,
    })

    // 18. rejected → 更新 proposal status="failed", failureReason
    if (!dispatchResult.accepted) {
      const failureReason = dispatchResult.rejectionReason ?? "DISPATCH_REJECTED"
      await prisma.executionProposal.updateMany({
        where: { workspaceId, proposalId },
        data: {
          status: "failed",
          failureReason,
        },
      })

      await writeAuditLog({
        actor,
        action: AuditAction.ANSWER_EXECUTION_PROPOSAL_FAILED,
        targetType: "proposal",
        targetId: proposalId,
        detail: `执行提案调度失败: ${failureReason}`,
        workspaceId,
        traceId,
        riskLevel: "high",
        contextSnapshot: {
          proposalId,
          taskId,
          workflowRunId,
          failureReason,
        },
      })

      return {
        proposalId,
        taskId,
        workflowRunId,
        status: "failed",
        accepted: false,
        rejectionReason: failureReason,
      }
    }

    // 19. accepted=true → 更新 proposal status="queued"
    await prisma.executionProposal.updateMany({
      where: { workspaceId, proposalId },
      data: {
        status: "queued",
      },
    })

    logger.info("[execution-proposal-dispatch-service] proposal dispatched", {
      workspaceId,
      proposalId,
      taskId,
      workflowRunId,
      traceId,
    })

    return {
      proposalId,
      taskId,
      workflowRunId,
      status: "queued",
      accepted: true,
      rejectionReason: null,
    }
  } catch (error) {
    // 20. 异常处理
    const failureReason =
      error instanceof Error ? error.message : "DISPATCH_EXCEPTION"

    try {
      await prisma.executionProposal.updateMany({
        where: { workspaceId, proposalId },
        data: {
          status: "failed",
          failureReason,
        },
      })
    } catch (updateErr) {
      logger.error(
        "[execution-proposal-dispatch-service] failed to mark proposal as failed",
        {
          workspaceId,
          proposalId,
          error: updateErr instanceof Error ? updateErr.message : String(updateErr),
        },
      )
    }

    await writeAuditLog({
      actor,
      action: AuditAction.ANSWER_EXECUTION_PROPOSAL_FAILED,
      targetType: "proposal",
      targetId: proposalId,
      detail: `执行提案调度异常: ${failureReason}`,
      workspaceId,
      traceId,
      riskLevel: "high",
      contextSnapshot: {
        proposalId,
        taskId,
        workflowRunId,
        error: failureReason,
      },
    })

    logger.error("[execution-proposal-dispatch-service] dispatch exception", {
      workspaceId,
      proposalId,
      error: failureReason,
    })

    return {
      proposalId,
      taskId,
      workflowRunId,
      status: "failed",
      accepted: false,
      rejectionReason: failureReason,
    }
  }
}
