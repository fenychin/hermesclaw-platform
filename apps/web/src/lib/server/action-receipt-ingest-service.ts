/**
 * ActionReceipt Ingest Service
 *
 * 接收 OpenClaw 回传的 ActionReceipt，校验、幂等持久化、审计、投影。
 *
 * 三域归属：Hermes（控制面 / 回执接收边界）
 *
 * 职责：
 * - Zod 校验 ActionReceipt 契约
 * - 校验 workspaceId / taskId / workflowRunId / proposalId 关联一致性
 * - 幂等检查（receiptId 唯一）
 * - 计算 receiptHash（使用 receipt-store.ts 的 generateReceiptHash）
 * - 持久化 receipt（使用 receipt-store.ts 的 storeReceipt）
 * - 写 AuditLog: OPENCLAW_RECEIPT_INGESTED / OPENCLAW_RECEIPT_INGEST_FAILED / OPENCLAW_RECEIPT_STORE_FAILED
 * - 创建 ExecutionProposalEvidenceLink（evidenceKind="action_receipt"）
 * - 更新 Answer execution projection（receiptCompleteness）
 * - 写 ExecutionProposalEvent（receipt_received）
 *
 * 强制约束（落地 AGENTS.md §3.4 与 V3 第 4 批-4.2）：
 * - 不可逆写操作必须声明 compensationStrategy（schema 校验已强制）
 * - 无回执的写操作默认视为高风险；receipt 缺失不得将 proposal/workflow 标记为 completed
 * - 无效、越权、关联不匹配 payload 返回 ok=false（不写脏数据）
 * - 幂等写入 receipt（重复 receiptId 视为已接收）
 */
import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import {
  ActionReceiptSchema,
  AuditAction,
  type ActionReceipt,
} from "@orrix/agent-os/event-contracts"
import {
  storeReceipt,
  generateReceiptHash,
} from "@/lib/server/receipt-store"
import { findMissingReceipts } from "@/lib/server/receipt-store"
import { updateAnswerExecutionProjection } from "@/lib/server/answer-execution-projection-service"

// ─── 输入 ────────────────────────────────────────────────────────────────

export interface IngestActionReceiptInput {
  /** OpenClaw 回传的原始 ActionReceipt */
  receipt: ActionReceipt
  /** 工作空间 ID（来自 callback URL 上下文） */
  workspaceId: string
  /** 关联的执行提案 ID */
  proposalId: string
}

export interface IngestActionReceiptResult {
  ok: boolean
  reason?: string
}

// ─── 主服务 ──────────────────────────────────────────────────────────────

/**
 * 接收并持久化 ActionReceipt。
 *
 * 流程详见文件头注释。
 * 失败策略：
 * - 校验失败 / 关联不匹配 → 直接返回 ok=false（不写脏数据）
 * - storeReceipt 失败 → 写 OPENCLAW_RECEIPT_STORE_FAILED 审计，返回 ok=false
 * - 后续投影失败 → 不阻断（receipt 已持久化）
 */
export async function ingestActionReceipt(
  input: IngestActionReceiptInput,
): Promise<IngestActionReceiptResult> {
  const { receipt, workspaceId, proposalId } = input

  // 1. Zod 校验 ActionReceipt 契约
  const parseResult = ActionReceiptSchema.safeParse(receipt)
  if (!parseResult.success) {
    await writeAuditLog({
      actor: "system",
      action: AuditAction.OPENCLAW_RECEIPT_INGEST_FAILED,
      targetType: "ActionReceipt",
      targetId: receipt?.receiptId ?? "unknown",
      detail: `ActionReceipt 校验失败：${parseResult.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
      riskLevel: "high",
      workspaceId,
      contextSnapshot: {
        proposalId,
        receiptId: receipt?.receiptId,
        error: "schema_validation_failed",
      },
    })
    return { ok: false, reason: "schema_validation_failed" }
  }
  const validated = parseResult.data
  const traceId = validated.traceId ?? proposalId

  // 2. 校验 workspaceId / taskId / workflowRunId / proposalId 关联一致性
  const relationCheck = await verifyProposalRelation({
    workspaceId,
    proposalId,
    taskId: validated.taskId,
    workflowRunId: validated.workflowRunId,
  })
  if (!relationCheck.ok) {
    await writeAuditLog({
      actor: "system",
      action: AuditAction.OPENCLAW_RECEIPT_INGEST_FAILED,
      targetType: "ActionReceipt",
      targetId: validated.receiptId,
      detail: `关联校验失败：${relationCheck.reason}`,
      riskLevel: "high",
      workspaceId,
      contextSnapshot: {
        proposalId,
        taskId: validated.taskId,
        workflowRunId: validated.workflowRunId,
        receiptId: validated.receiptId,
        error: relationCheck.reason,
      },
      workflowRunId: validated.workflowRunId,
      traceId,
    })
    return { ok: false, reason: relationCheck.reason }
  }

  // 3. 幂等检查（receiptId 唯一）
  const existing = await prisma.actionReceipt.findUnique({
    where: { receiptId: validated.receiptId },
    select: { id: true },
  })
  if (existing) {
    // 幂等：重复 receiptId 视为已接收，返回 ok=true
    logger.info(
      "[action-receipt-ingest] 幂等命中，receiptId 已存在，视为已接收",
      { receiptId: validated.receiptId, workspaceId, proposalId },
    )
    return { ok: true }
  }

  // 4. 计算 receiptHash（用于校验与证据链）
  const computedReceiptHash = generateReceiptHash({
    receiptId: validated.receiptId,
    taskId: validated.taskId,
    workflowRunId: validated.workflowRunId,
    connectorId: validated.connectorId,
    outcome: validated.outcome,
    executedAt: validated.executedAt,
    response: validated.response,
    errorCode: validated.errorCode,
  })

  // 5. 持久化 receipt（使用 receipt-store.ts 的 storeReceipt）
  try {
    await storeReceipt({
      receiptId: validated.receiptId,
      taskId: validated.taskId,
      workflowRunId: validated.workflowRunId,
      connectorId: validated.connectorId,
      idempotencyKey: validated.idempotencyKey,
      outcome: validated.outcome,
      executedAt: validated.executedAt,
      response: validated.response,
      errorCode: validated.errorCode,
      failureReason: validated.failureReason,
      retryable: validated.retryable,
      durationMs: validated.durationMs,
      compensationStrategy: validated.compensationStrategy,
      version: validated.version,
      workspaceId,
      traceId,
    })
  } catch (error) {
    // 6. 如果 storeReceipt 失败：写 AuditLog: OPENCLAW_RECEIPT_STORE_FAILED，返回 ok=false
    logger.error(
      "[action-receipt-ingest] ActionReceipt 持久化失败",
      { receiptId: validated.receiptId, workspaceId, proposalId, error },
    )
    await writeAuditLog({
      actor: "system",
      action: AuditAction.OPENCLAW_RECEIPT_STORE_FAILED,
      targetType: "ActionReceipt",
      targetId: validated.receiptId,
      detail: `回执持久化失败：${error instanceof Error ? error.message : String(error)}`,
      riskLevel: "high",
      workspaceId,
      contextSnapshot: {
        proposalId,
        taskId: validated.taskId,
        workflowRunId: validated.workflowRunId,
        receiptId: validated.receiptId,
        connectorId: validated.connectorId,
        outcome: validated.outcome,
        computedReceiptHash,
        error: "store_failed",
      },
      workflowRunId: validated.workflowRunId,
      traceId,
    })
    return { ok: false, reason: "store_failed" }
  }

  // 7. 写 AuditLog: OPENCLAW_RECEIPT_INGESTED
  await writeAuditLog({
    actor: "system",
    action: AuditAction.OPENCLAW_RECEIPT_INGESTED,
    targetType: "ActionReceipt",
    targetId: validated.receiptId,
    detail: `ActionReceipt 已接收：outcome=${validated.outcome}, connectorId=${validated.connectorId}`,
    riskLevel: validated.outcome === "failure" ? "medium" : "low",
    workspaceId,
    contextSnapshot: {
      proposalId,
      taskId: validated.taskId,
      workflowRunId: validated.workflowRunId,
      receiptId: validated.receiptId,
      connectorId: validated.connectorId,
      outcome: validated.outcome,
      receiptHash: computedReceiptHash,
      errorCode: validated.errorCode,
      retryable: validated.retryable,
      durationMs: validated.durationMs,
      compensationStrategy: validated.compensationStrategy,
    },
    workflowRunId: validated.workflowRunId,
    traceId,
  })

  // 8. 创建 ExecutionProposalEvidenceLink（evidenceKind="action_receipt"）
  try {
    await prisma.executionProposalEvidenceLink.create({
      data: {
        proposalId,
        workspaceId,
        evidenceId: validated.receiptId,
        evidenceKind: "action_receipt",
        receiptId: validated.receiptId,
      },
    })
  } catch (error) {
    // 唯一约束冲突表示已存在（幂等场景），其他错误只 warn 不阻断
    logger.warn(
      "[action-receipt-ingest] EvidenceLink 创建失败（不阻断）",
      { receiptId: validated.receiptId, proposalId, error },
    )
  }

  // 9. 更新 Answer execution projection（receiptCompleteness）
  const receiptCompleteness = await computeReceiptCompleteness({
    workspaceId,
    workflowRunId: validated.workflowRunId,
    proposalId,
  })

  await updateAnswerExecutionProjection({
    workspaceId,
    answerId: relationCheck.answerId,
    receiptCompleteness,
    taskId: validated.taskId,
    workflowRunId: validated.workflowRunId,
    traceId,
  }).catch((error) => {
    logger.warn(
      "[action-receipt-ingest] Answer 投影更新失败（不阻断）",
      { receiptId: validated.receiptId, error },
    )
  })

  // 10. 写 proposal.receipt_received 事件（ExecutionProposalEvent）
  try {
    await prisma.executionProposalEvent.create({
      data: {
        proposalId,
        workspaceId,
        eventType: "receipt.received",
        eventPayload: {
          receiptId: validated.receiptId,
          taskId: validated.taskId,
          workflowRunId: validated.workflowRunId,
          connectorId: validated.connectorId,
          outcome: validated.outcome,
          executedAt: validated.executedAt,
          receiptHash: computedReceiptHash,
          errorCode: validated.errorCode ?? null,
          failureReason: validated.failureReason ?? null,
          retryable: validated.retryable ?? false,
          durationMs: validated.durationMs ?? null,
          compensationStrategy: validated.compensationStrategy ?? null,
        } as object,
        traceId,
        actor: "openclaw",
      },
    })
  } catch (error) {
    logger.warn(
      "[action-receipt-ingest] ExecutionProposalEvent 写入失败（不阻断）",
      { receiptId: validated.receiptId, proposalId, error },
    )
  }

  return { ok: true }
}

// ─── 关联校验 ────────────────────────────────────────────────────────────

// discriminated union：ok=true 时 answerId 必定存在，便于类型收窄
type ProposalRelationResult =
  | { ok: true; answerId: string }
  | { ok: false; reason: string }

async function verifyProposalRelation(args: {
  workspaceId: string
  proposalId: string
  taskId: string
  workflowRunId: string
}): Promise<ProposalRelationResult> {
  const proposal = await prisma.executionProposal.findUnique({
    where: { proposalId: args.proposalId },
    select: {
      workspaceId: true,
      taskId: true,
      workflowRunId: true,
      answerId: true,
      steps: true,
    },
  })

  if (!proposal) {
    return { ok: false, reason: "proposal_not_found" }
  }
  if (proposal.workspaceId !== args.workspaceId) {
    return { ok: false, reason: "workspace_mismatch" }
  }
  if (proposal.taskId !== args.taskId) {
    return { ok: false, reason: "task_id_mismatch" }
  }
  if (proposal.workflowRunId !== args.workflowRunId) {
    return { ok: false, reason: "workflow_run_id_mismatch" }
  }
  return { ok: true, answerId: proposal.answerId }
}

// ─── 回执完整性计算 ──────────────────────────────────────────────────────

/**
 * 计算 receipt completeness 投影值。
 *
 * 规则：
 * - 提取 proposal.steps 中所有 isExternalAction=true 的步骤的 capabilityKey（作为期望 connectorId 近似）
 * - 使用 findMissingReceipts 检测缺失
 * - 缺失=0 → "complete"
 * - 缺失>0 → "partial"（如果已收到部分）或 "missing"（全部缺失）
 *
 * 注：steps 中的 capabilityKey 与 connectorId 在 capability mapping 阶段对齐；
 * 若无法精确对齐（mapping 缺失），保守返回 "partial" 避免误判 completed。
 */
async function computeReceiptCompleteness(args: {
  workspaceId: string
  workflowRunId: string
  proposalId: string
}): Promise<"not_applicable" | "complete" | "partial" | "missing"> {
  try {
    const proposal = await prisma.executionProposal.findUnique({
      where: { proposalId: args.proposalId },
      select: { steps: true },
    })
    if (!proposal) {
      return "missing"
    }

    const steps = Array.isArray(proposal.steps) ? (proposal.steps as Array<Record<string, unknown>>) : []
    const externalSteps = steps.filter(
      (s) => s && s.isExternalAction === true && typeof s.capabilityKey === "string",
    )

    // 没有外部动作步骤 → 回执不适用
    if (externalSteps.length === 0) {
      return "not_applicable"
    }

    // 期望收到的 connectorId 集合（用 capabilityKey 作为期望标识）
    const expectedConnectorIds = Array.from(
      new Set(
        externalSteps.map((s: Record<string, unknown>) => s.capabilityKey as string),
      ),
    )

    const missing = await findMissingReceipts(
      args.workspaceId,
      args.workflowRunId,
      expectedConnectorIds,
    )

    if (missing.length === 0) {
      return "complete"
    }
    if (missing.length === expectedConnectorIds.length) {
      return "missing"
    }
    return "partial"
  } catch (error) {
    // 计算失败时保守返回 partial（避免误判为 completed）
    logger.warn(
      "[action-receipt-ingest] receipt completeness 计算失败，保守返回 partial",
      { workflowRunId: args.workflowRunId, proposalId: args.proposalId, error },
    )
    return "partial"
  }
}
