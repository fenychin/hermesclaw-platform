/**
 * ExecutionProposal Service — 创建执行提案（Hermes 控制面）
 *
 * HermesClaw V3 第 4 批。
 * 域：Hermes Runtime Contract（执行提案创建 / 审批门控）。
 *
 * 流程（严格顺序）：
 * 1. 校验 workspace / conversation / answer 归属
 * 2. 加载真实 AnswerRun / AnswerViewModel（从 AnswerSnapshot 表）
 * 3. 仅从 AnswerViewModel.executionCandidates 读取候选动作
 * 4. 无 candidate 返回 EXECUTION_NOT_AVAILABLE，禁止从文本猜动作
 * 5. 通过 Hermes policy + Industry Pack mapping 解析 capability
 * 6. 校验 capability health / mapping / policy snapshot
 * 7. 计算 risk、automation、不可逆性、补偿策略
 * 8. 创建 trace step: proposal.generate
 * 9. 按 workspaceId + answerId + clientRequestId 幂等创建 proposal
 * 10. 写 AuditLog：requested、created
 * 11. 运行 automation gate
 * 12. gate 阻断：proposal=blocked，写 blockedReason、AuditLog、ProposalEvent
 * 13. 需要审批：创建真实 ApprovalCheckpoint，proposal=approval_required
 * 14. 无需审批：proposal=approved 或 draft，按现有 policy
 * 15. 返回真实 proposal
 *
 * 不得调用 OpenClaw、connector 或 connector execute API。
 */
import crypto from "crypto"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import { createApprovalCheckpoint, HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS } from "@/lib/server/approval"
import { checkAutomationGate } from "@/lib/server/guardrail"
import { getWorkspaceActivePolicySnapshotVersion } from "@/lib/server/policy-snapshot-service"
import {
  AuditAction,
  type AnswerViewModel,
  type ExecutionProposal,
  type ExecutionProposalStep,
  type ExecutionCandidate,
  type AutomationLevel,
  type RiskLevel,
} from "@orrix/agent-os/event-contracts"
import {
  ExecutionProposalSchema,
  EXECUTION_PROPOSAL_VERSION,
  AnswerViewModelSchema,
} from "@orrix/agent-os/event-contracts"
import {
  selectExecutionCandidates,
  computeProposalRiskLevel,
  computeRequiresHumanApproval,
  deriveAutomationLevel,
  buildProposalStepFromCandidate,
  sanitizeInputSummary,
} from "./execution-proposal-policy"

// ==============================
// 异常类型
// ==============================

export class AnswerNotFoundError extends Error {
  constructor(public readonly answerId: string) {
    super(`AnswerSnapshot not found for answerId: ${answerId}`)
    this.name = "AnswerNotFoundError"
  }
}

// ==============================
// 输入 / 输出类型
// ==============================

export interface CreateExecutionProposalInput {
  workspaceId: string
  actorId: string
  answerId: string
  conversationId: string
  intent: {
    userIntentSummary: string
    selectedActionIds: string[]
  }
  clientRequestId: string
}

export interface CreateExecutionProposalResult {
  proposalId: string
  status: ExecutionProposal["status"]
  automationLevel: AutomationLevel
  riskLevel: RiskLevel
  requiresHumanApproval: boolean
  approvalCheckpointId: string | null
  blockedReason: string | null
  auditTraceId: string
}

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
// 1. createExecutionProposal
// ==============================

export async function createExecutionProposal(
  input: CreateExecutionProposalInput,
): Promise<CreateExecutionProposalResult> {
  const { workspaceId, actorId, answerId, conversationId, intent, clientRequestId } = input

  // 1. 生成 traceId
  const traceId = `trace-${crypto.randomUUID()}`
  const proposalId = `prop-${crypto.randomUUID()}`

  // 2. 写 ANSWER_EXECUTION_PROPOSAL_REQUESTED 审计
  const actor = await safeActor()
  await writeAuditLog({
    actor,
    action: AuditAction.ANSWER_EXECUTION_PROPOSAL_REQUESTED,
    targetType: "proposal",
    targetId: proposalId,
    detail: `执行提案已请求: answerId=${answerId}, conversationId=${conversationId}`,
    workspaceId,
    traceId,
    contextSnapshot: {
      answerId,
      conversationId,
      selectedActionIds: intent.selectedActionIds,
      userIntentSummary: sanitizeInputSummary(intent.userIntentSummary),
      clientRequestId,
    },
  })

  // 3. 幂等检查
  const existing = await prisma.executionProposal.findFirst({
    where: {
      workspaceId,
      answerId,
      idempotencyKey: clientRequestId,
    },
  })
  if (existing) {
    logger.info("[execution-proposal-service] idempotent replay", {
      workspaceId,
      proposalId: existing.proposalId,
      clientRequestId,
    })
    const existingProposal = mapDbToProposal(existing)
    return {
      proposalId: existingProposal.proposalId,
      status: existingProposal.status,
      automationLevel: existingProposal.automationLevel,
      riskLevel: existingProposal.riskLevel,
      requiresHumanApproval: existingProposal.requiresHumanApproval,
      approvalCheckpointId: existingProposal.approvalCheckpointId,
      blockedReason: existingProposal.blockedReason,
      auditTraceId: existingProposal.auditTraceId,
    }
  }

  // 4. 加载 AnswerSnapshot
  const snapshot = await prisma.answerSnapshot.findFirst({
    where: { workspaceId, answerId },
  })
  if (!snapshot) {
    throw new AnswerNotFoundError(answerId)
  }

  // 5. 解析 answerViewModel（JSON.parse 后 AnswerViewModelSchema 校验）
  let answerViewModel: AnswerViewModel
  try {
    const raw =
      typeof snapshot.answerViewModel === "string"
        ? JSON.parse(snapshot.answerViewModel)
        : snapshot.answerViewModel
    answerViewModel = AnswerViewModelSchema.parse(raw) as AnswerViewModel
  } catch (err) {
    logger.error("[execution-proposal-service] AnswerViewModel parse failed", {
      workspaceId,
      answerId,
      error: err instanceof Error ? err.message : String(err),
    })
    throw new AnswerNotFoundError(answerId)
  }

  // 6. 从 answerViewModel.executionCandidates 读取候选动作
  const candidates: ExecutionCandidate[] = answerViewModel.executionCandidates ?? []

  // 7. 调用 selectExecutionCandidates 筛选 selectedActionIds
  const { selected: selectedCandidates, missing } = selectExecutionCandidates({
    candidates,
    selectedActionIds: intent.selectedActionIds,
  })

  // 8. 如果 selected 为空 → 返回 status=blocked, blockedReason=EXECUTION_NOT_AVAILABLE
  if (selectedCandidates.length === 0) {
    logger.info("[execution-proposal-service] no execution candidates matched", {
      workspaceId,
      answerId,
      selectedActionIds: intent.selectedActionIds,
      missing,
    })

    await writeAuditLog({
      actor,
      action: AuditAction.ANSWER_EXECUTION_PROPOSAL_BLOCKED,
      targetType: "proposal",
      targetId: proposalId,
      detail: "EXECUTION_NOT_AVAILABLE: 无匹配的候选执行动作，禁止从文本猜动作",
      workspaceId,
      traceId,
      riskLevel: "low",
      contextSnapshot: {
        answerId,
        conversationId,
        reason: "EXECUTION_NOT_AVAILABLE",
        selectedActionIds: intent.selectedActionIds,
        candidateCount: candidates.length,
        missing,
      },
    })

    return {
      proposalId,
      status: "blocked",
      automationLevel: "L1",
      riskLevel: "low",
      requiresHumanApproval: false,
      approvalCheckpointId: null,
      blockedReason: "EXECUTION_NOT_AVAILABLE",
      auditTraceId: traceId,
    }
  }

  // 9. 调用 buildProposalStepFromCandidate 构建步骤
  const steps: ExecutionProposalStep[] = selectedCandidates.map((candidate) =>
    buildProposalStepFromCandidate(candidate),
  )

  // 10. 调用 computeProposalRiskLevel 计算风险
  const riskLevel = computeProposalRiskLevel(steps)

  // 11. 调用 computeRequiresHumanApproval 计算是否需审批
  const requiresHumanApproval = computeRequiresHumanApproval(steps)

  // 12. 调用 deriveAutomationLevel 派生 automationLevel
  const automationLevel = deriveAutomationLevel(riskLevel)

  // 13. 调用 getWorkspaceActivePolicySnapshotVersion 获取 policy snapshot（fail-closed）
  const policySnapshotVersion = await getWorkspaceActivePolicySnapshotVersion(workspaceId)

  // 14. 调用 checkAutomationGate 门禁判定
  const gate = await checkAutomationGate({
    automationLevel,
    riskLevel,
    confirmed: false,
    actionName: "执行提案创建",
  })

  // 15. 根据 gate 结果决定 status
  let status: ExecutionProposal["status"]
  let blockedReason: string | null = null
  let approvalCheckpointId: string | null = null

  if (gate.ok) {
    // gate.ok=true → status=approved (L1/L2)
    status = "approved"
  } else {
    // gate.ok=false
    const gateLevel = gate.level
    if (gateLevel === "L4") {
      // L4 → blocked
      status = "blocked"
      blockedReason = "L4_FORBIDDEN"
    } else if (gateLevel === "L3") {
      // L3 → approval_required, 创建 ApprovalCheckpoint
      status = "approval_required"

      const sanitizedIntentSummary = sanitizeInputSummary(intent.userIntentSummary)
      const title = `执行提案: ${sanitizedIntentSummary}`.slice(0, 200)

      const triggerReason =
        riskLevel === "critical"
          ? "risk.level.critical"
          : riskLevel === "high"
            ? "risk.level.high"
            : steps.some((s) => s.isIrreversible)
              ? "irreversible.action"
              : "automation.level.l3_l4"

      const checkpoint = await createApprovalCheckpoint({
        workspaceId,
        taskId: undefined,
        workflowRunId: undefined,
        proposalId,
        triggerReason,
        riskLevel,
        automationLevel,
        actionSummary: `执行提案审批: ${title}`,
        inputSnapshot: {
          proposalId,
          answerId,
          conversationId,
          userIntentSummary: sanitizedIntentSummary,
          selectedActionIds: intent.selectedActionIds,
          steps: steps.map((s) => ({
            stepId: s.stepId,
            label: s.label,
            capabilityKey: s.capabilityKey,
            capabilityType: s.capabilityType,
          })),
          riskLevel,
          automationLevel,
        },
        policySnapshotVersion,
        expiresAt: new Date(Date.now() + HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS),
        creator: actor,
      })
      approvalCheckpointId = checkpoint.checkpointId
    } else {
      // 兜底：未知 gate 阻断原因，fail-closed
      status = "blocked"
      blockedReason = "GATE_BLOCKED_UNKNOWN"
    }
  }

  // 16. 持久化到 prisma.executionProposal.create
  const sanitizedIntentSummary = sanitizeInputSummary(intent.userIntentSummary)
  const title = `执行提案: ${sanitizedIntentSummary}`.slice(0, 200)
  const rationale = `基于 AnswerViewModel.executionCandidates 自动生成，共 ${steps.length} 个步骤，风险等级 ${riskLevel}，自动化等级 ${automationLevel}`

  const approvalStatus =
    status === "approval_required"
      ? "pending"
      : status === "blocked"
        ? "blocked"
        : "not_required"

  await prisma.executionProposal.create({
    data: {
      proposalId,
      workspaceId,
      answerId,
      conversationId,
      requestedBy: actorId,
      title,
      userIntentSummary: sanitizedIntentSummary,
      rationale,
      status,
      automationLevel,
      riskLevel,
      requiresHumanApproval,
      approvalStatus,
      approvalCheckpointId,
      steps: steps as unknown as import("@/generated/prisma-v3/client").Prisma.InputJsonValue,
      taskId: null,
      workflowRunId: null,
      workflowId: null,
      executionSummaryId: null,
      auditTraceId: traceId,
      idempotencyKey: clientRequestId,
      policySnapshotVersion,
      blockedReason,
      failureReason: null,
      rollbackReason: null,
      dispatchedAt: null,
      completedAt: null,
      version: EXECUTION_PROPOSAL_VERSION,
    },
  })

  // 17. 写审计
  const auditAction =
    status === "blocked"
      ? AuditAction.ANSWER_EXECUTION_PROPOSAL_BLOCKED
      : status === "approval_required"
        ? AuditAction.ANSWER_EXECUTION_PROPOSAL_APPROVAL_REQUESTED
        : AuditAction.ANSWER_EXECUTION_PROPOSAL_CREATED

  const auditRiskLevel: "low" | "medium" | "high" =
    riskLevel === "critical" || riskLevel === "high"
      ? "high"
      : riskLevel === "medium"
        ? "medium"
        : "low"

  await writeAuditLog({
    actor,
    action: auditAction,
    targetType: "proposal",
    targetId: proposalId,
    detail:
      status === "blocked"
        ? `执行提案已阻断: ${blockedReason}`
        : status === "approval_required"
          ? `执行提案需审批，checkpointId=${approvalCheckpointId}`
          : "执行提案已创建",
    workspaceId,
    traceId,
    riskLevel: auditRiskLevel,
    contextSnapshot: {
      answerId,
      conversationId,
      proposalId,
      status,
      automationLevel,
      riskLevel,
      requiresHumanApproval,
      approvalCheckpointId,
      blockedReason,
      stepCount: steps.length,
      policySnapshotVersion,
    },
  })

  // 18. 创建 ExecutionProposalEvent 记录
  const eventType =
    status === "blocked"
      ? "blocked"
      : status === "approval_required"
        ? "approval_requested"
        : "created"

  await prisma.executionProposalEvent.create({
    data: {
      proposalId,
      workspaceId,
      eventType,
      eventPayload: {
        answerId,
        conversationId,
        status,
        automationLevel,
        riskLevel,
        requiresHumanApproval,
        approvalCheckpointId,
        blockedReason,
        stepCount: steps.length,
        selectedActionIds: intent.selectedActionIds,
      } as unknown as import("@/generated/prisma-v3/client").Prisma.InputJsonValue,
      traceId,
      actor,
    },
  })

  // 19. 返回 result
  logger.info("[execution-proposal-service] proposal created", {
    workspaceId,
    proposalId,
    status,
    automationLevel,
    riskLevel,
    traceId,
  })

  return {
    proposalId,
    status,
    automationLevel,
    riskLevel,
    requiresHumanApproval,
    approvalCheckpointId,
    blockedReason,
    auditTraceId: traceId,
  }
}

// ==============================
// 2. getExecutionProposal
// ==============================

export async function getExecutionProposal(input: {
  workspaceId: string
  proposalId: string
}): Promise<ExecutionProposal | null> {
  const dbRecord = await prisma.executionProposal.findFirst({
    where: {
      workspaceId: input.workspaceId,
      proposalId: input.proposalId,
    },
  })

  if (!dbRecord) {
    return null
  }

  const proposal = mapDbToProposal(dbRecord)

  // 通过 ExecutionProposalSchema 校验后返回
  const parsed = ExecutionProposalSchema.safeParse(proposal)
  if (!parsed.success) {
    logger.warn("[execution-proposal-service] proposal schema validation failed", {
      workspaceId: input.workspaceId,
      proposalId: input.proposalId,
      error: parsed.error.message,
    })
    return null
  }

  return parsed.data
}

// ==============================
// 3. mapDbToProposal（私有）
// ==============================

function mapDbToProposal(
  dbRecord: {
    proposalId: string
    workspaceId: string
    answerId: string
    conversationId: string
    requestedBy: string
    title: string
    userIntentSummary: string
    rationale: string
    status: string
    automationLevel: string
    riskLevel: string
    requiresHumanApproval: boolean
    approvalStatus: string
    approvalCheckpointId: string | null
    steps: unknown
    taskId: string | null
    workflowRunId: string | null
    workflowId: string | null
    executionSummaryId: string | null
    auditTraceId: string
    idempotencyKey: string
    policySnapshotVersion: string
    blockedReason: string | null
    failureReason: string | null
    rollbackReason: string | null
    dispatchedAt: Date | null
    completedAt: Date | null
    version: string
    createdAt: Date
    updatedAt: Date
  },
): ExecutionProposal {
  // 解析 steps（可能为 JSON 字符串或已解析对象）
  let steps: ExecutionProposalStep[]
  try {
    steps =
      typeof dbRecord.steps === "string"
        ? (JSON.parse(dbRecord.steps) as ExecutionProposalStep[])
        : (dbRecord.steps as ExecutionProposalStep[])
  } catch {
    steps = []
  }

  return {
    version: EXECUTION_PROPOSAL_VERSION,
    proposalId: dbRecord.proposalId,
    answerId: dbRecord.answerId,
    conversationId: dbRecord.conversationId,
    workspaceId: dbRecord.workspaceId,
    requestedBy: dbRecord.requestedBy,
    title: dbRecord.title,
    userIntentSummary: dbRecord.userIntentSummary,
    rationale: dbRecord.rationale,
    status: dbRecord.status as ExecutionProposal["status"],
    automationLevel: dbRecord.automationLevel as AutomationLevel,
    riskLevel: dbRecord.riskLevel as RiskLevel,
    requiresHumanApproval: dbRecord.requiresHumanApproval,
    approvalStatus: dbRecord.approvalStatus as ExecutionProposal["approvalStatus"],
    approvalCheckpointId: dbRecord.approvalCheckpointId,
    steps,
    taskId: dbRecord.taskId,
    workflowRunId: dbRecord.workflowRunId,
    workflowId: dbRecord.workflowId,
    executionSummaryId: dbRecord.executionSummaryId,
    auditTraceId: dbRecord.auditTraceId,
    idempotencyKey: dbRecord.idempotencyKey,
    policySnapshotVersion: dbRecord.policySnapshotVersion,
    blockedReason: dbRecord.blockedReason,
    failureReason: dbRecord.failureReason,
    rollbackReason: dbRecord.rollbackReason,
    createdAt: dbRecord.createdAt.toISOString(),
    updatedAt: dbRecord.updatedAt.toISOString(),
    dispatchedAt: dbRecord.dispatchedAt ? dbRecord.dispatchedAt.toISOString() : null,
    completedAt: dbRecord.completedAt ? dbRecord.completedAt.toISOString() : null,
  }
}

// ==============================
// 4. cancelExecutionProposal（第 4 批-4.3）
// ==============================

export interface CancelExecutionProposalInput {
  workspaceId: string
  proposalId: string
  actorId: string
  clientRequestId: string
}

export interface CancelExecutionProposalResult {
  proposalId: string
  status: ExecutionProposal["status"]
  accepted: boolean
  rejectionReason: string | null
}

const CANCELLABLE_STATUSES = ["queued", "dispatching", "running", "approved", "draft"]

export async function cancelExecutionProposal(
  input: CancelExecutionProposalInput,
): Promise<CancelExecutionProposalResult> {
  const { workspaceId, proposalId, actorId, clientRequestId } = input
  const actor = await safeActor()

  // 1. 加载 proposal（复用 auditTraceId + 状态校验）
  const dbRecord = await prisma.executionProposal.findFirst({
    where: { workspaceId, proposalId },
  })

  // 2. 生成 traceId（如 proposal 已有 auditTraceId 则复用）
  const traceId = dbRecord?.auditTraceId ?? `trace-${crypto.randomUUID()}`

  // 3. 写 AuditLog: ANSWER_EXECUTION_PROPOSAL_CANCEL_REQUESTED
  await writeAuditLog({
    actor,
    action: AuditAction.ANSWER_EXECUTION_PROPOSAL_CANCEL_REQUESTED,
    targetType: "proposal",
    targetId: proposalId,
    detail: `执行提案取消已请求: proposalId=${proposalId}`,
    workspaceId,
    traceId,
    contextSnapshot: {
      proposalId,
      actorId,
      clientRequestId,
      currentStatus: dbRecord?.status ?? "unknown",
    },
  })

  // 4. proposal 不存在
  if (!dbRecord) {
    return {
      proposalId,
      status: "failed" as ExecutionProposal["status"],
      accepted: false,
      rejectionReason: "PROPOSAL_NOT_FOUND",
    }
  }

  // 5. 幂等检查：已 cancelled 直接返回 accepted
  if (dbRecord.status === "cancelled") {
    return {
      proposalId,
      status: "cancelled" as ExecutionProposal["status"],
      accepted: true,
      rejectionReason: null,
    }
  }

  // 6. 校验：只有 queued/dispatching/running/approved/draft 可以 cancel
  if (!CANCELLABLE_STATUSES.includes(dbRecord.status)) {
    return {
      proposalId,
      status: dbRecord.status as ExecutionProposal["status"],
      accepted: false,
      rejectionReason: "CANCEL_NOT_ALLOWED",
    }
  }

  const previousStatus = dbRecord.status
  const wasRunning = previousStatus === "running"

  // 7. 更新 proposal.status = "cancelled"
  await prisma.executionProposal.updateMany({
    where: { workspaceId, proposalId },
    data: { status: "cancelled" },
  })

  // 8. 写 ExecutionProposalEvent (eventType="cancel.requested")
  await prisma.executionProposalEvent.create({
    data: {
      proposalId,
      workspaceId,
      eventType: "cancel.requested",
      eventPayload: {
        previousStatus,
        actorId,
        clientRequestId,
      } as unknown as import("@/generated/prisma-v3/client").Prisma.InputJsonValue,
      traceId,
      actor,
    },
  })

  // 9. 如果取消的是正在执行的（running），记 failure 审计
  if (wasRunning) {
    await writeAuditLog({
      actor,
      action: AuditAction.ANSWER_EXECUTION_PROPOSAL_FAILED,
      targetType: "proposal",
      targetId: proposalId,
      detail: `执行提案因取消而中断失败: proposalId=${proposalId}`,
      workspaceId,
      traceId,
      riskLevel: "high",
      contextSnapshot: {
        proposalId,
        previousStatus,
        reason: "CANCELLED_WHILE_RUNNING",
      },
    })
  }

  logger.info("[execution-proposal-service] proposal cancelled", {
    workspaceId,
    proposalId,
    previousStatus,
    traceId,
  })

  return {
    proposalId,
    status: "cancelled" as ExecutionProposal["status"],
    accepted: true,
    rejectionReason: null,
  }
}

// ==============================
// 5. requestRollback（第 4 批-4.3）
// ==============================

export interface RequestRollbackInput {
  workspaceId: string
  proposalId: string
  actorId: string
  clientRequestId: string
  rollbackReason: string
}

export interface RequestRollbackResult {
  proposalId: string
  status: ExecutionProposal["status"]
  accepted: boolean
  rejectionReason: string | null
  rollbackProposalId: string | null
}

const ROLLBACKABLE_STATUSES = ["completed", "partial", "failed"]

export async function requestRollback(
  input: RequestRollbackInput,
): Promise<RequestRollbackResult> {
  const { workspaceId, proposalId, actorId, clientRequestId, rollbackReason } = input
  const actor = await safeActor()

  // 1. 加载 proposal
  const dbRecord = await prisma.executionProposal.findFirst({
    where: { workspaceId, proposalId },
  })

  // 2. 生成 traceId
  const traceId = dbRecord?.auditTraceId ?? `trace-${crypto.randomUUID()}`

  // 3. 写 AuditLog: ANSWER_EXECUTION_PROPOSAL_ROLLBACK_REQUESTED
  await writeAuditLog({
    actor,
    action: AuditAction.ANSWER_EXECUTION_PROPOSAL_ROLLBACK_REQUESTED,
    targetType: "proposal",
    targetId: proposalId,
    detail: `执行提案回滚已请求: proposalId=${proposalId}, reason=${rollbackReason}`,
    workspaceId,
    traceId,
    riskLevel: "high",
    contextSnapshot: {
      proposalId,
      actorId,
      clientRequestId,
      rollbackReason,
      currentStatus: dbRecord?.status ?? "unknown",
    },
  })

  // 4. proposal 不存在
  if (!dbRecord) {
    return {
      proposalId,
      status: "failed" as ExecutionProposal["status"],
      accepted: false,
      rejectionReason: "PROPOSAL_NOT_FOUND",
      rollbackProposalId: null,
    }
  }

  // 5. 幂等检查：已 rollback_required 或 rolled_back 直接返回 accepted
  if (dbRecord.status === "rollback_required" || dbRecord.status === "rolled_back") {
    return {
      proposalId,
      status: dbRecord.status as ExecutionProposal["status"],
      accepted: true,
      rejectionReason: null,
      rollbackProposalId: null,
    }
  }

  // 6. 校验：只有 completed/partial/failed 可以 request rollback
  if (!ROLLBACKABLE_STATUSES.includes(dbRecord.status)) {
    return {
      proposalId,
      status: dbRecord.status as ExecutionProposal["status"],
      accepted: false,
      rejectionReason: "ROLLBACK_NOT_ALLOWED",
      rollbackProposalId: null,
    }
  }

  const previousStatus = dbRecord.status

  // 7. 更新 proposal.status = "rollback_required", rollbackReason
  await prisma.executionProposal.updateMany({
    where: { workspaceId, proposalId },
    data: {
      status: "rollback_required",
      rollbackReason,
    },
  })

  // 8. 写 ExecutionProposalEvent (eventType="rollback.requested")
  await prisma.executionProposalEvent.create({
    data: {
      proposalId,
      workspaceId,
      eventType: "rollback.requested",
      eventPayload: {
        previousStatus,
        rollbackReason,
        actorId,
        clientRequestId,
      } as unknown as import("@/generated/prisma-v3/client").Prisma.InputJsonValue,
      traceId,
      actor,
    },
  })

  logger.info("[execution-proposal-service] rollback requested", {
    workspaceId,
    proposalId,
    previousStatus,
    traceId,
  })

  // 9. 返回结果（本批不创建回滚 proposal，只标记状态）
  return {
    proposalId,
    status: "rollback_required" as ExecutionProposal["status"],
    accepted: true,
    rejectionReason: null,
    rollbackProposalId: null,
  }
}

// ==============================
// 6. listExecutionProposalEvents（SSE 安全投影，第 4 批-4.3）
// ==============================

export interface ExecutionProposalEventProjection {
  eventType: string
  eventPayload: Record<string, unknown>
  createdAt: string
  traceId: string | null
}

const SENSITIVE_KEY_FRAGMENTS = [
  "authorization",
  "cookie",
  "token",
  "secret",
  "password",
  "apikey",
  "credential",
]

function sanitizeEventPayload(payload: unknown): Record<string, unknown> {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return {}
  }
  const obj = payload as Record<string, unknown>
  const sanitized: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(obj)) {
    const lowerKey = key.toLowerCase()
    if (SENSITIVE_KEY_FRAGMENTS.some((frag) => lowerKey.includes(frag))) {
      sanitized[key] = "[REDACTED]"
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
      sanitized[key] = sanitizeEventPayload(value)
    } else {
      sanitized[key] = value
    }
  }
  return sanitized
}

export async function listExecutionProposalEvents(input: {
  workspaceId: string
  proposalId: string
  afterCreatedAt?: Date
  limit?: number
}): Promise<ExecutionProposalEventProjection[]> {
  const events = await prisma.executionProposalEvent.findMany({
    where: {
      workspaceId: input.workspaceId,
      proposalId: input.proposalId,
      ...(input.afterCreatedAt ? { createdAt: { gt: input.afterCreatedAt } } : {}),
    },
    orderBy: { createdAt: "asc" },
    take: input.limit ?? 100,
  })

  return events.map((e) => ({
    eventType: e.eventType,
    eventPayload: sanitizeEventPayload(e.eventPayload),
    createdAt: e.createdAt.toISOString(),
    traceId: e.traceId,
  }))
}
