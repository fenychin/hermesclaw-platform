/**
 * Execution Summary Service
 *
 * Hermes 在 run 终态后生成 ExecutionSummary，裁决最终状态。
 *
 * 三域归属：Hermes（控制面 / 执行裁决）
 *
 * 职责：
 * - 查询 workflowRunId 关联的所有 ExecutionEvent / ActionReceipt
 * - 查询 proposal.steps 获取步骤元数据（expectedEvidenceKinds / isExternalAction / isIrreversible）
 * - 计算 receipt completeness（是否有缺失的外部动作 receipt）
 * - 裁决 finalStatus（cancelled / failed / partial / completed）
 * - 调用 computeExecutionSummaryAggregates 获取 eventCount / receiptHashes
 * - 调用 storeExecutionSummary 持久化
 * - 写 AuditLog: EXECUTION_SUMMARY_CREATED
 * - 更新 ExecutionProposal（executionSummaryId, status, completedAt）
 * - 更新 WorkflowRun（status, completedAt）
 * - 更新 Answer execution projection
 * - 附加 EvidenceRef（workflow summary / event / receipt）
 * - 使用脱敏摘要，不写 OpenClaw raw response
 *
 * 强制约束（落地 V3 第 4 批-4.2 / AGENTS.md §3.2）：
 * - completed 只能由本服务裁决；不得在 event/receipt 接收路径提前写 completed
 * - receipt 缺失时不得裁决为 completed（保守降级为 partial 或 status_pending_confirmation）
 * - 不可逆步骤失败 → 直接 failed（不降级为 partial）
 * - finalStatus 决策必须有可审计依据（事件轨迹 + 回执）
 * - 仅写脱敏摘要到 AuditLog.contextSnapshot，不携带 OpenClaw raw response
 */
import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import {
  AuditAction,
  type ExecutionSummary as ExecutionSummaryContract,
} from "@orrix/agent-os/event-contracts"
import {
  storeExecutionSummary,
  computeExecutionSummaryAggregates,
} from "@/lib/server/execution-summary-store"
import { updateAnswerExecutionProjection } from "@/lib/server/answer-execution-projection-service"
import { findMissingReceipts } from "@/lib/server/receipt-store"

// ─── 输入 ────────────────────────────────────────────────────────────────

export interface GenerateExecutionSummaryInput {
  workspaceId: string
  workflowRunId: string
  taskId: string
  proposalId: string
  traceId: string
}

export interface GenerateExecutionSummaryResult {
  ok: boolean
  summary?: ExecutionSummaryContract
  reason?: string
}

// ─── finalStatus 裁决结果 ─────────────────────────────────────────────────

interface AdjudicationResult {
  finalStatus: "completed" | "failed" | "cancelled" | "partial"
  error?: string
}

// ─── 主服务 ──────────────────────────────────────────────────────────────

/**
 * 在 run 终态后生成 ExecutionSummary，裁决最终状态。
 *
 * 流程详见文件头注释。
 * 幂等性：若同 workflowRunId 已存在 ExecutionSummary，直接返回已存在的摘要。
 */
export async function generateExecutionSummary(
  input: GenerateExecutionSummaryInput,
): Promise<GenerateExecutionSummaryResult> {
  const { workspaceId, workflowRunId, taskId, proposalId, traceId } = input

  try {
    // 幂等检查：若已存在 ExecutionSummary，直接返回
    const existing = await prisma.executionSummary.findFirst({
      where: { workspaceId, workflowRunId },
      orderBy: { createdAt: "desc" },
    })
    if (existing) {
      logger.info(
        "[execution-summary] ExecutionSummary 已存在，幂等返回",
        { workflowRunId, summaryId: existing.summaryId },
      )
      return {
        ok: true,
        summary: {
          summaryId: existing.summaryId,
          taskId: existing.taskId,
          workflowRunId: existing.workflowRunId,
          finalStatus: existing.finalStatus as
            | "completed"
            | "failed"
            | "cancelled"
            | "partial",
          startedAt: existing.startedAt.toISOString(),
          completedAt: existing.completedAt.toISOString(),
          eventCount: existing.eventCount,
          receiptHashes: parseReceiptHashes(existing.receiptHashes),
          error: existing.error ?? undefined,
          version: existing.version,
        },
      }
    }

    // 1. 查询该 workflowRunId 的所有 ExecutionEvent
    const events = await prisma.executionEvent.findMany({
      where: { workspaceId, workflowRunId },
      orderBy: { timestamp: "asc" },
    })

    // 2. 查询该 workflowRunId 的所有 ActionReceipt
    const receipts = await prisma.actionReceipt.findMany({
      where: { workspaceId, workflowRunId },
      orderBy: { executedAt: "asc" },
    })

    // 3. 查询 proposal.steps（获取 expectedEvidenceKinds / isExternalAction / isIrreversible）
    const proposal = await prisma.executionProposal.findUnique({
      where: { proposalId },
      select: {
        steps: true,
        answerId: true,
        auditTraceId: true,
        dispatchedAt: true,
      },
    })
    if (!proposal) {
      logger.warn(
        "[execution-summary] proposal 不存在，无法生成 summary",
        { proposalId, workflowRunId },
      )
      return { ok: false, reason: "proposal_not_found" }
    }

    const steps = Array.isArray(proposal.steps) ? (proposal.steps as Record<string, unknown>[]) : []

    // 4. 计算 receipt completeness（是否有缺失的外部动作 receipt）
    const externalSteps = steps.filter(
      (s) => s && s.isExternalAction === true && typeof s.capabilityKey === "string",
    )
    const expectedConnectorIds = Array.from(
      new Set(externalSteps.map((s) => s.capabilityKey as string)),
    )
    const missingConnectorIds =
      expectedConnectorIds.length > 0
        ? await findMissingReceipts(workspaceId, workflowRunId, expectedConnectorIds)
        : []
    const hasMissingReceipts = missingConnectorIds.length > 0

    // 5. 裁决 finalStatus
    const adjudication = adjudicateFinalStatus({
      events: events.map((e) => ({
        eventType: e.eventType,
        status: e.status,
        timestamp: e.timestamp,
      })),
      receipts: receipts.map((r) => ({
        outcome: r.outcome,
        connectorId: r.connectorId,
        failureReason: r.failureReason,
        errorCode: r.errorCode,
      })),
      steps,
      hasMissingReceipts,
    })

    // 6. 调用 computeExecutionSummaryAggregates 获取 eventCount / receiptHashes
    const aggregates = await computeExecutionSummaryAggregates(
      workspaceId,
      workflowRunId,
    )

    // 计算 startedAt / completedAt
    const eventTimestamps = events.map((e) => e.timestamp.getTime())
    const startedAt =
      eventTimestamps.length > 0
        ? new Date(Math.min(...eventTimestamps))
        : proposal.dispatchedAt ?? new Date()
    const completedAt =
      eventTimestamps.length > 0
        ? new Date(Math.max(...eventTimestamps))
        : new Date()

    // 7. 生成 summaryId 并持久化
    const summaryId = `sum-${workflowRunId}-${Date.now()}`
    const summary: ExecutionSummaryContract = {
      summaryId,
      taskId,
      workflowRunId,
      finalStatus: adjudication.finalStatus,
      startedAt: startedAt.toISOString(),
      completedAt: completedAt.toISOString(),
      eventCount: aggregates.eventCount,
      receiptHashes: aggregates.receiptHashes,
      error: adjudication.error,
      version: "1.0.0",
    }

    await storeExecutionSummary({
      summaryId,
      taskId,
      workflowRunId,
      workspaceId,
      finalStatus: adjudication.finalStatus,
      startedAt,
      completedAt,
      eventCount: aggregates.eventCount,
      receiptHashes: aggregates.receiptHashes,
      error: adjudication.error,
      version: "1.0.0",
    })

    // 8. 写 AuditLog: EXECUTION_SUMMARY_CREATED（脱敏摘要，不含 raw response）
    await writeAuditLog({
      actor: "system",
      action: AuditAction.EXECUTION_SUMMARY_CREATED,
      targetType: "ExecutionSummary",
      targetId: summaryId,
      detail: `ExecutionSummary 已生成：finalStatus=${adjudication.finalStatus}, eventCount=${aggregates.eventCount}, missingReceipts=${missingConnectorIds.length}`,
      riskLevel:
        adjudication.finalStatus === "failed" ? "high"
        : adjudication.finalStatus === "partial" ? "medium"
        : "low",
      workspaceId,
      // 仅脱敏摘要；不携带 OpenClaw raw response
      contextSnapshot: {
        proposalId,
        taskId,
        workflowRunId,
        traceId,
        summaryId,
        finalStatus: adjudication.finalStatus,
        eventCount: aggregates.eventCount,
        receiptCount: aggregates.receiptHashes.length,
        missingReceiptCount: missingConnectorIds.length,
        // 仅记录 connectorId 列表（不携带 response body）
        missingConnectorIds,
        error: adjudication.error ?? null,
      },
      workflowRunId,
      traceId,
    })

    // 9. 更新 ExecutionProposal（executionSummaryId, status, completedAt）
    // status 映射规则：
    //   - finalStatus=completed → proposal.status="completed"（仅此处可写 completed）
    //   - finalStatus=failed → proposal.status="failed"
    //   - finalStatus=cancelled → proposal.status="cancelled"
    //   - finalStatus=partial 且 receipt 缺失 → proposal.status="status_pending_confirmation"
    //     （不直接 completed，等待人工确认或后续 receipt 补全）
    //   - finalStatus=partial 其他 → proposal.status="partial"
    const nextProposalStatus = mapFinalStatusToProposalStatus(
      adjudication.finalStatus,
      hasMissingReceipts,
    )
    try {
      await prisma.executionProposal.update({
        where: { proposalId },
        data: {
          executionSummaryId: summaryId,
          status: nextProposalStatus,
          completedAt:
            adjudication.finalStatus === "completed" ? completedAt : null,
          // failed 状态补充 failureReason（契约要求）
          failureReason:
            adjudication.finalStatus === "failed"
              ? (adjudication.error ?? "execution_failed")
              : null,
        },
      })
    } catch (error) {
      logger.warn(
        "[execution-summary] ExecutionProposal 状态更新失败（不阻断）",
        { proposalId, nextProposalStatus, error },
      )
    }

    // 10. 更新 WorkflowRun（status, completedAt）
    const workflowRunStatus = mapFinalStatusToWorkflowRunStatus(
      adjudication.finalStatus,
    )
    try {
      await prisma.workflowRun.updateMany({
        where: { runId: workflowRunId, workspaceId },
        data: {
          status: workflowRunStatus,
          completedAt,
          durationMs:
            completedAt.getTime() - startedAt.getTime(),
        },
      })
    } catch (error) {
      logger.warn(
        "[execution-summary] WorkflowRun 状态更新失败（不阻断）",
        { workflowRunId, workflowRunStatus, error },
      )
    }

    // 11. 更新 Answer execution projection
    await updateAnswerExecutionProjection({
      workspaceId,
      answerId: proposal.answerId,
      eventStreamStatus:
        adjudication.finalStatus === "completed"
          ? "completed"
          : adjudication.finalStatus === "failed"
            ? "failed"
            : adjudication.finalStatus === "cancelled"
              ? "cancelled"
              : "partial",
      receiptCompleteness: hasMissingReceipts
        ? "partial"
        : expectedConnectorIds.length === 0
          ? "not_applicable"
          : "complete",
      taskId,
      workflowRunId,
      traceId,
    }).catch((error) => {
      logger.warn(
        "[execution-summary] Answer 投影更新失败（不阻断）",
        { proposalId, error },
      )
    })

    // 12. 附加 EvidenceRef（workflow summary / event / receipt）
    // 仅创建 summary 级 evidence link；event/receipt 级 evidence link 已在各自 ingest 时创建
    try {
      await prisma.executionProposalEvidenceLink.create({
        data: {
          proposalId,
          workspaceId,
          evidenceId: summaryId,
          evidenceKind: "workflow_summary",
        },
      })
    } catch (error) {
      // 唯一约束冲突或其他错误 → 不阻断（summary 已生成）
      logger.warn(
        "[execution-summary] EvidenceLink 创建失败（不阻断）",
        { summaryId, proposalId, error },
      )
    }

    return { ok: true, summary }
  } catch (error) {
    logger.error(
      "[execution-summary] 生成异常",
      { workspaceId, workflowRunId, taskId, proposalId, error },
    )
    return { ok: false, reason: "internal_error" }
  }
}

// ─── 裁决 finalStatus ───────────────────────────────────────────────────

interface AdjudicateInput {
  events: Array<{
    eventType: string
    status: string
    timestamp: Date
  }>
  receipts: Array<{
    outcome: string
    connectorId: string
    failureReason: string | null
    errorCode: string | null
  }>
  steps: Record<string, unknown>[]
  hasMissingReceipts: boolean
}

/**
 * 裁决最终状态。规则见文件头注释。
 *
 * 优先级：
 * 1. 有 run.cancelled 事件 → cancelled
 * 2. 不可逆步骤失败（isIrreversible=true 的步骤关联 receipt outcome=failure）→ failed
 * 3. 任意步骤失败 → partial
 * 4. receipt 缺失 → partial（不生成 completed）
 * 5. 全部成功且 receipt 完整 → completed
 */
function adjudicateFinalStatus(input: AdjudicateInput): AdjudicationResult {
  const { events, receipts, steps, hasMissingReceipts } = input

  // 1. 检查 run.cancelled 事件
  const hasCancelled = events.some((e) => e.eventType === "run.cancelled")
  if (hasCancelled) {
    return {
      finalStatus: "cancelled",
      error: undefined,
    }
  }

  // 收集失败回执
  const failureReceipts = receipts.filter((r) => r.outcome === "failure")

  // 2. 不可逆步骤失败 → failed
  const irreversibleStepCapabilityKeys = new Set(
    steps
      .filter((s) => s && s.isIrreversible === true && typeof s.capabilityKey === "string")
      .map((s) => s.capabilityKey as string),
  )
  const irreversibleFailure = failureReceipts.find((r) =>
    irreversibleStepCapabilityKeys.has(r.connectorId),
  )
  if (irreversibleFailure) {
    return {
      finalStatus: "failed",
      error: `不可逆步骤失败：connectorId=${irreversibleFailure.connectorId}` +
        (irreversibleFailure.failureReason ? `, reason=${irreversibleFailure.failureReason}` : "") +
        (irreversibleFailure.errorCode ? `, code=${irreversibleFailure.errorCode}` : ""),
    }
  }

  // 3. 任意步骤失败 → partial
  if (failureReceipts.length > 0) {
    return {
      finalStatus: "partial",
      error: `部分步骤失败：${failureReceipts.length}/${receipts.length} 回执为 failure`,
    }
  }

  // 4. receipt 缺失 → partial（不生成 completed）
  if (hasMissingReceipts) {
    return {
      finalStatus: "partial",
      error: "部分外部动作回执缺失，无法裁决为 completed",
    }
  }

  // 5. 检查是否有 run.completed 事件 + 全部成功 → completed
  const hasCompleted = events.some((e) => e.eventType === "run.completed")
  const hasFailed = events.some(
    (e) => e.eventType === "run.failed" || e.status === "failed",
  )
  if (hasFailed) {
    return {
      finalStatus: "failed",
      error: "存在 run.failed 事件",
    }
  }
  if (hasCompleted) {
    return { finalStatus: "completed" }
  }

  // 兜底：没有明确终态事件时保守返回 partial
  return {
    finalStatus: "partial",
    error: "未检测到明确的 run.completed/run.failed 事件",
  }
}

// ─── 状态映射 ────────────────────────────────────────────────────────────

/**
 * 将 finalStatus 映射为 ExecutionProposal.status。
 *
 * 强制约束：
 * - finalStatus=completed → proposal.status="completed"（仅此处可写 completed）
 * - finalStatus=failed → proposal.status="failed"
 * - finalStatus=cancelled → proposal.status="cancelled"
 * - finalStatus=partial + receipt 缺失 → "status_pending_confirmation"
 * - finalStatus=partial 其他 → "partial"
 */
function mapFinalStatusToProposalStatus(
  finalStatus: "completed" | "failed" | "cancelled" | "partial",
  hasMissingReceipts: boolean,
): string {
  if (finalStatus === "completed") return "completed"
  if (finalStatus === "failed") return "failed"
  if (finalStatus === "cancelled") return "cancelled"
  // partial
  if (hasMissingReceipts) return "status_pending_confirmation"
  return "partial"
}

/**
 * 将 finalStatus 映射为 WorkflowRun.status。
 */
function mapFinalStatusToWorkflowRunStatus(
  finalStatus: "completed" | "failed" | "cancelled" | "partial",
): string {
  if (finalStatus === "completed") return "completed"
  if (finalStatus === "failed") return "failed"
  if (finalStatus === "cancelled") return "cancelled"
  return "running" // partial → 保持 running，等待后续裁决
}

// ─── 工具函数 ────────────────────────────────────────────────────────────

/**
 * 解析 ExecutionSummary.receiptHashes 字段（DB 存储为 JSON 字符串）。
 */
function parseReceiptHashes(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return parsed.filter((h): h is string => typeof h === "string")
    }
    return []
  } catch {
    return []
  }
}
