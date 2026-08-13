/**
 * OpenClaw Dispatch Adapter —— Hermes 侧桥接层
 *
 * 域：Hermes Runtime Contract（桥接 Hermes dispatch → OpenClaw 执行）。
 *
 * 职责：
 * - 实现 dispatchApprovedTaskEnvelope 真实逻辑
 * - 获取 ConnectorLease（通过 prisma）
 * - 构造 connectorExecutor（本批使用受控 mock executor）
 * - 构造 eventCallback / receiptCallback（进程内直接调用 ingest service）
 * - 调用 @hermesclaw/openclaw-adapter 的 executeApprovedProposal
 *
 * 禁止：
 * - 浏览器侧调用
 * - 无 lease 执行 connector
 * - OpenClaw 自行修改审批结论
 * - 修改 AnswerViewModel（仅通过 answer-execution-projection-service 更新 governance）
 */
import { logger } from "@/lib/logger"
import { writeAuditLog } from "@/lib/server/audit"
import { acquireLease } from "@/lib/server/connectors"
import {
  AuditAction,
  type TaskEnvelope,
  type ExecutionProposalStep,
  type ConnectorLease,
  type ExecutionEvent,
  type ActionReceipt,
} from "@hermesclaw/event-contracts"
import {
  executeApprovedProposal,
  type ConnectorExecutor,
  type EventCallback,
  type ReceiptCallback,
} from "@hermesclaw/openclaw-adapter"

// ─── 类型定义 ─────────────────────────────────────────────────────────

export interface DispatchApprovedTaskEnvelopeInput {
  envelope: TaskEnvelope
  workflowRunId: string
  proposalId: string
  traceId: string
  /** 要执行的步骤列表（来自 ExecutionProposal.steps） */
  steps: ExecutionProposalStep[]
  /** workspaceId */
  workspaceId: string
  /** 可选：自定义 connector executor（不提供则使用默认 mock） */
  connectorExecutor?: ConnectorExecutor
}

export interface DispatchApprovedTaskEnvelopeResult {
  accepted: boolean
  rejectionReason?: string
  /** 产生的事件列表（用于审计和调试） */
  eventCount: number
  /** 产生的回执列表（用于审计和调试） */
  receiptCount: number
}

// ─── 辅助：风险等级 → 审计风险等级 ────────────────────────────────────

function toAuditRiskLevel(
  riskLevel: string,
): "low" | "medium" | "high" {
  return riskLevel === "critical" || riskLevel === "high"
    ? "high"
    : riskLevel === "medium"
      ? "medium"
      : "low"
}

// ─── 默认 Mock Connector Executor ────────────────────────────────────

/**
 * 默认 connector executor —— 本批使用受控 mock。
 *
 * 后续批次替换为真实 OpenClaw Gateway 调用。
 * Mock 行为：
 * - 返回 success outcome
 * - response 包含 sanitized 摘要
 * - durationMs 模拟 100ms
 */
const defaultConnectorExecutor: ConnectorExecutor = async (step, _lease) => {
  void _lease
  // 模拟执行延迟
  await new Promise((resolve) => setTimeout(resolve, 10))

  return {
    outcome: "success" as const,
    response: {
      stepId: step.stepId,
      capabilityKey: step.capabilityKey,
      capabilityType: step.capabilityType,
      message: "Mock execution completed",
    },
    durationMs: 100,
  }
}

// ─── 主函数 ─────────────────────────────────────────────────────────

/**
 * dispatchApprovedTaskEnvelope —— 真实实现
 *
 * 严格顺序（规范 A 节）：
 * 1. 获取 ConnectorLease
 * 2. 校验 lease
 * 3. 调用 executeApprovedProposal
 * 4. 返回结果
 *
 * 本批 connectorExecutor 使用 mock，不调用真实 OpenClaw Gateway。
 * event/receipt callback 使用进程内 ingest service（非 HTTP publisher）。
 */
export async function dispatchApprovedTaskEnvelope(
  input: DispatchApprovedTaskEnvelopeInput,
): Promise<DispatchApprovedTaskEnvelopeResult> {
  const {
    envelope,
    workflowRunId,
    proposalId,
    traceId,
    steps,
    workspaceId,
    connectorExecutor = defaultConnectorExecutor,
  } = input

  const actor = "system"

  // 1. 获取 ConnectorLease
  //    使用 steps 中第一个 connector 类型的 capabilityKey 作为 connectorId
  const connectorStep = steps.find((s) => s.capabilityType === "connector") ?? steps[0]
  const connectorId = connectorStep?.capabilityKey ?? "default-connector"

  // 计算所需最大风险等级
  const riskRank: Record<string, number> = { low: 1, medium: 2, high: 3, critical: 4 }
  const maxRiskRank = steps.reduce((max, s) => {
    const rank = riskRank[s.riskLevel] ?? 0
    return rank > max ? rank : max
  }, 0)
  const maxRiskLevel =
    Object.entries(riskRank).find(([, v]) => v === maxRiskRank)?.[0] ?? "low"

  let lease: ConnectorLease
  try {
    const rawLease = await acquireLease({
      workspaceId,
      connectorId,
      taskId: envelope.taskId,
      runtimeId: "openclaw-runtime",
      scope: ["execute"],
      maxRiskLevel,
      ttlMinutes: 60,
      traceId,
      policySnapshotVersion: envelope.policySnapshotVersion,
    })

    // 转换 @/types ConnectorLease → event-contracts ConnectorLease
    // 差异：taskId 可选→必填，status 可能含 pending_approval→收窄为 3 值
    lease = {
      leaseId: rawLease.leaseId,
      taskId: rawLease.taskId ?? envelope.taskId,
      workspaceId: rawLease.workspaceId,
      connectorId: rawLease.connectorId,
      runtimeId: rawLease.runtimeId,
      grantedAt: rawLease.grantedAt,
      expiresAt: rawLease.expiresAt,
      scope: rawLease.scope,
      maxRiskLevel: rawLease.maxRiskLevel,
      status: (rawLease.status === "active" ? "active" : rawLease.status === "revoked" ? "revoked" : "expired") as "active" | "expired" | "revoked",
      version: rawLease.version,
      traceId: rawLease.traceId,
      approvalSnapshotId: rawLease.approvalSnapshotId ?? null,
      policySnapshotVersion: rawLease.policySnapshotVersion,
    }

    // 写 lease acquired 审计
    await writeAuditLog({
      actor,
      action: AuditAction.OPENCLAW_LEASE_ACQUIRED,
      targetType: "connector",
      targetId: connectorId,
      detail: `ConnectorLease 已获取: leaseId=${lease.leaseId}, connectorId=${connectorId}`,
      workspaceId,
      traceId,
      riskLevel: toAuditRiskLevel(maxRiskLevel),
      contextSnapshot: {
        proposalId,
        taskId: envelope.taskId,
        workflowRunId,
        leaseId: lease.leaseId,
        connectorId,
        maxRiskLevel,
        scope: lease.scope,
      },
    })
  } catch (err) {
    const reason = err instanceof Error ? err.message : "LEASE_ACQUIRE_FAILED"

    // 写 lease rejected 审计
    await writeAuditLog({
      actor,
      action: AuditAction.OPENCLAW_LEASE_REJECTED,
      targetType: "connector",
      targetId: connectorId,
      detail: `ConnectorLease 获取失败: ${reason}`,
      workspaceId,
      traceId,
      riskLevel: "high",
      contextSnapshot: {
        proposalId,
        taskId: envelope.taskId,
        workflowRunId,
        connectorId,
        reason,
      },
    })

    return {
      accepted: false,
      rejectionReason: `LEASE_ACQUIRE_FAILED: ${reason}`,
      eventCount: 0,
      receiptCount: 0,
    }
  }

  // 2. 构造 eventCallback（进程内直接调用 ingest service）
  const eventCallback: EventCallback = async (
    event: ExecutionEvent,
    wsId: string,
    propId: string,
  ) => {
    try {
      // 延迟导入避免循环依赖
      const { ingestExecutionEvent } = await import(
        "@/lib/server/execution-event-ingest-service"
      )
      await ingestExecutionEvent({
        event,
        workspaceId: wsId,
        proposalId: propId,
      })
    } catch (err) {
      logger.warn("[openclaw-dispatch-adapter] eventCallback failed", {
        eventId: event.eventId,
        proposalId: propId,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  // 3. 构造 receiptCallback（进程内直接调用 ingest service）
  const receiptCallback: ReceiptCallback = async (
    receipt: ActionReceipt,
    wsId: string,
    propId: string,
  ) => {
    try {
      // 延迟导入避免循环依赖
      const { ingestActionReceipt } = await import(
        "@/lib/server/action-receipt-ingest-service"
      )
      await ingestActionReceipt({
        receipt,
        workspaceId: wsId,
        proposalId: propId,
      })
    } catch (err) {
      logger.warn("[openclaw-dispatch-adapter] receiptCallback failed", {
        receiptId: receipt.receiptId,
        proposalId: propId,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  // 4. 调用 executeApprovedProposal
  const result = await executeApprovedProposal({
    envelope,
    workflowRunId,
    proposalId,
    traceId,
    lease,
    steps,
    connectorExecutor,
    eventCallback,
    receiptCallback,
    workspaceId,
    runtimeId: "openclaw-runtime",
  })

  logger.info("[openclaw-dispatch-adapter] execution completed", {
    workspaceId,
    proposalId,
    taskId: envelope.taskId,
    workflowRunId,
    traceId,
    accepted: result.accepted,
    eventCount: result.events.length,
    receiptCount: result.receipts.length,
    rejectionReason: result.rejectionReason,
  })

  return {
    accepted: result.accepted,
    rejectionReason: result.rejectionReason,
    eventCount: result.events.length,
    receiptCount: result.receipts.length,
  }
}
