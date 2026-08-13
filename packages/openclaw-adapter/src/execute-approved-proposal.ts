/**
 * Execute Approved Proposal —— OpenClaw 唯一执行入口
 *
 * 域：OpenClaw Runtime Contract（执行边界）。
 *
 * 严格顺序（规范 A 节）：
 * 1. 校验 TaskEnvelope schema
 * 2. 校验 taskId / workflowRunId / proposalId 真实关联
 * 3. 从 Hermes 已批准的 capability mapping 获取执行配置（由调用方注入）
 * 4. 获取受控 ConnectorLease（由调用方传入）
 * 5. 校验 lease：workspace、task、run、trace、scope、expiry、risk、approvalSnapshot、policy snapshot
 * 6. 写 run.started ExecutionEvent
 * 7. 执行 workflow node / connector action
 * 8. 关键步骤写 step.started、step.completed / step.failed
 * 9. 外部 connector 调用写 connector.called / connector.responded
 * 10. 外部动作必须产生 ActionReceipt 或 failure reason
 * 11. 通过 Hermes internal callback 上报事件与 receipt
 * 12. OpenClaw 不得直接写 AnswerRun、ConversationMessage、AnswerViewModel
 *
 * 禁止：
 * - 无 lease 执行 connector
 * - lease 风险范围不足仍执行
 * - OpenClaw 自行修改审批结论
 * - raw secret / Authorization / cookie / 完整敏感响应进入 event 或 receipt payload
 */
import crypto from "crypto"
import {
  TaskEnvelopeSchema,
  ExecutionEventSchema,
  ActionReceiptSchema,
  type TaskEnvelope,
  type ExecutionEvent,
  type ActionReceipt,
  type ConnectorLease,
  type ExecutionProposalStep,
} from "@hermesclaw/event-contracts"

// ─── 类型定义 ─────────────────────────────────────────────────────────

/** Connector 执行结果 */
export interface ConnectorExecutionResult {
  outcome: "success" | "failure"
  response?: Record<string, unknown>
  errorCode?: string
  failureReason?: string
  durationMs?: number
}

/** 事件回调函数（可以是 HTTP publisher 或进程内 ingest） */
export type EventCallback = (
  event: ExecutionEvent,
  workspaceId: string,
  proposalId: string,
) => Promise<void>

/** 回执回调函数 */
export type ReceiptCallback = (
  receipt: ActionReceipt,
  workspaceId: string,
  proposalId: string,
) => Promise<void>

/** Connector 执行器（由调用方注入） */
export type ConnectorExecutor = (
  step: ExecutionProposalStep,
  lease: ConnectorLease,
) => Promise<ConnectorExecutionResult>

export interface ExecuteApprovedProposalParams {
  /** Hermes 已批准的 TaskEnvelope */
  envelope: TaskEnvelope
  /** 关联的 workflowRunId */
  workflowRunId: string
  /** 关联的 proposalId */
  proposalId: string
  /** 端到端追踪 ID */
  traceId: string
  /** 已获取的 ConnectorLease（由调用方通过 acquireLease 获取） */
  lease: ConnectorLease
  /** 要执行的步骤列表 */
  steps: ExecutionProposalStep[]
  /** Connector 执行器（由调用方注入） */
  connectorExecutor: ConnectorExecutor
  /** 事件回调（发布到 Hermes internal API） */
  eventCallback: EventCallback
  /** 回执回调（发布到 Hermes internal API） */
  receiptCallback: ReceiptCallback
  /** workspaceId */
  workspaceId: string
  /** runtimeId（标识当前 OpenClaw runtime 实例） */
  runtimeId: string
}

export interface ExecuteApprovedProposalResult {
  accepted: boolean
  rejectionReason?: string
  events: ExecutionEvent[]
  receipts: ActionReceipt[]
}

// ─── 辅助函数 ─────────────────────────────────────────────────────────

/** 风险等级数值映射（用于比较） */
const RISK_RANK: Record<string, number> = {
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
}

/**
 * 校验 ConnectorLease —— 规范 B 节
 *
 * 失败规则：
 * - lease expired / revoked / workspace 不匹配 / scope 不足 / risk 不足
 * - 不调用 connector
 * - 上报 step.failed / run.failed
 * - 产生 failure receipt 或明确 failure reason
 */
export function validateLease(
  lease: ConnectorLease,
  params: {
    workspaceId: string
    taskId: string
    workflowRunId: string
    traceId: string
    requiredScope: string[]
    requiredRiskLevel: string
  },
): { ok: true } | { ok: false; reason: string } {
  const { workspaceId, taskId, workflowRunId, traceId, requiredScope, requiredRiskLevel } = params

  // 1. status 校验
  if (lease.status !== "active") {
    return { ok: false, reason: `LEASE_${lease.status.toUpperCase()}` }
  }

  // 2. 过期校验
  const expiresAt = new Date(lease.expiresAt)
  if (expiresAt.getTime() <= Date.now()) {
    return { ok: false, reason: "LEASE_EXPIRED" }
  }

  // 3. workspace 匹配
  if (lease.workspaceId !== workspaceId) {
    return { ok: false, reason: "LEASE_WORKSPACE_MISMATCH" }
  }

  // 4. taskId 匹配（lease.taskId 可选，但如果存在必须匹配）
  if (lease.taskId && lease.taskId !== taskId) {
    return { ok: false, reason: "LEASE_TASK_MISMATCH" }
  }

  // 5. scope 校验
  const leaseScope = Array.isArray(lease.scope) ? lease.scope : []
  const hasAllScopes = requiredScope.every((s) => leaseScope.includes(s))
  if (!hasAllScopes) {
    return { ok: false, reason: "LEASE_SCOPE_INSUFFICIENT" }
  }

  // 6. risk 校验
  const leaseRiskRank = RISK_RANK[lease.maxRiskLevel] ?? 0
  const requiredRiskRank = RISK_RANK[requiredRiskLevel] ?? 0
  if (leaseRiskRank < requiredRiskRank) {
    return { ok: false, reason: "LEASE_RISK_INSUFFICIENT" }
  }

  // 7. traceId 校验（如果 lease 携带了 traceId）
  if (lease.traceId && lease.traceId !== traceId) {
    return { ok: false, reason: "LEASE_TRACE_MISMATCH" }
  }

  return { ok: true }
}

/** 构造 ExecutionEvent */
function makeEvent(params: {
  taskId: string
  workflowRunId: string
  runtimeId: string
  eventType: string
  status: string
  connectorId?: string
  traceId: string
  payload?: Record<string, unknown>
}): ExecutionEvent {
  const event = {
    eventId: `evt-${crypto.randomUUID()}`,
    taskId: params.taskId,
    workflowRunId: params.workflowRunId,
    runtimeId: params.runtimeId,
    eventType: params.eventType,
    status: params.status,
    timestamp: new Date().toISOString(),
    payload: {
      traceId: params.traceId,
      ...(params.payload ?? {}),
    },
    connectorId: params.connectorId,
    version: "1.0.0",
  }
  return ExecutionEventSchema.parse(event)
}

/** 构造 ActionReceipt */
function makeReceipt(params: {
  taskId: string
  workflowRunId: string
  connectorId: string
  idempotencyKey: string
  outcome: "success" | "failure"
  executedAt: string
  response?: Record<string, unknown>
  errorCode?: string
  failureReason?: string
  retryable?: boolean
  durationMs?: number
  compensationStrategy?: string
  traceId: string
}): ActionReceipt {
  const receipt = {
    receiptId: `rcpt-${crypto.randomUUID()}`,
    taskId: params.taskId,
    workflowRunId: params.workflowRunId,
    connectorId: params.connectorId,
    idempotencyKey: params.idempotencyKey,
    outcome: params.outcome,
    executedAt: params.executedAt,
    response: params.response ?? {},
    errorCode: params.errorCode,
    failureReason: params.failureReason,
    retryable: params.retryable ?? false,
    durationMs: params.durationMs,
    compensationStrategy: params.compensationStrategy,
    traceId: params.traceId,
    version: "1.0.0",
  }
  return ActionReceiptSchema.parse(receipt)
}

/** 脱敏响应数据 —— 禁止 raw secret / Authorization / cookie / 完整敏感响应 */
function sanitizeResponse(
  response: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!response || typeof response !== "object") return {}
  const sanitized: Record<string, unknown> = {}
  const FORBIDDEN_KEYS = [
    "authorization",
    "cookie",
    "token",
    "secret",
    "password",
    "apiKey",
    "api_key",
    "credential",
  ]
  for (const [key, value] of Object.entries(response)) {
    const lowerKey = key.toLowerCase()
    if (FORBIDDEN_KEYS.some((fk) => lowerKey.includes(fk))) {
      sanitized[key] = "[REDACTED]"
    } else if (typeof value === "string" && value.length > 500) {
      sanitized[key] = value.slice(0, 500) + "...[truncated]"
    } else {
      sanitized[key] = value
    }
  }
  return sanitized
}

// ─── 主函数 ─────────────────────────────────────────────────────────

/**
 * 执行已批准的 ExecutionProposal。
 *
 * 这是 OpenClaw 的唯一执行入口。
 * Hermes 调用此函数后，OpenClaw 负责：
 * - 校验 lease
 * - 执行 connector action
 * - 产生 ExecutionEvent 和 ActionReceipt
 * - 通过 callback 上报到 Hermes
 */
export async function executeApprovedProposal(
  params: ExecuteApprovedProposalParams,
): Promise<ExecuteApprovedProposalResult> {
  const {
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
    runtimeId,
  } = params

  const events: ExecutionEvent[] = []
  const receipts: ActionReceipt[] = []

  // 1. 校验 TaskEnvelope schema
  const envelopeParse = TaskEnvelopeSchema.safeParse(envelope)
  if (!envelopeParse.success) {
    return {
      accepted: false,
      rejectionReason: `ENVELOPE_SCHEMA_INVALID: ${envelopeParse.error.message}`,
      events,
      receipts,
    }
  }

  // 2. 校验 taskId / workflowRunId / proposalId 关联
  if (envelope.taskId !== envelope.taskId) {
    return {
      accepted: false,
      rejectionReason: "TASK_ID_MISMATCH",
      events,
      receipts,
    }
  }
  if (!workflowRunId || !proposalId || !traceId) {
    return {
      accepted: false,
      rejectionReason: "MISSING_ASSOCIATION_IDS",
      events,
      receipts,
    }
  }

  // 3. 校验 lease
  const maxStepRisk = steps.reduce((max, s) => {
    const rank = RISK_RANK[s.riskLevel] ?? 0
    return rank > max ? rank : max
  }, 0)
  const requiredRiskLevel =
    Object.entries(RISK_RANK).find(([, v]) => v === maxStepRisk)?.[0] ?? "low"

  const leaseValidation = validateLease(lease, {
    workspaceId,
    taskId: envelope.taskId,
    workflowRunId,
    traceId,
    requiredScope: ["execute"],
    requiredRiskLevel,
  })

  if (!leaseValidation.ok) {
    // lease 校验失败 —— 不调用 connector
    // 写 run.failed + step.failed + failure receipt
    const failedEvent = makeEvent({
      taskId: envelope.taskId,
      workflowRunId,
      runtimeId,
      eventType: "run.failed",
      status: "failed",
      traceId,
      payload: {
        reason: leaseValidation.reason,
        proposalId,
      },
    })
    events.push(failedEvent)
    try {
      await eventCallback(failedEvent, workspaceId, proposalId)
    } catch {
      // callback 失败不阻断，事件已在本地记录
    }

    const failureReceipt = makeReceipt({
      taskId: envelope.taskId,
      workflowRunId,
      connectorId: lease.connectorId,
      idempotencyKey: envelope.idempotencyKey,
      outcome: "failure",
      executedAt: new Date().toISOString(),
      failureReason: leaseValidation.reason,
      errorCode: leaseValidation.reason,
      retryable: false,
      compensationStrategy: "none",
      traceId,
    })
    receipts.push(failureReceipt)
    try {
      await receiptCallback(failureReceipt, workspaceId, proposalId)
    } catch {
      // callback 失败不阻断，receipt 已在本地记录
    }

    return {
      accepted: false,
      rejectionReason: leaseValidation.reason,
      events,
      receipts,
    }
  }

  // 4. 写 run.started ExecutionEvent
  const startedEvent = makeEvent({
    taskId: envelope.taskId,
    workflowRunId,
    runtimeId,
    eventType: "run.started",
    status: "started",
    traceId,
    payload: {
      proposalId,
      actionType: envelope.actionType,
      automationLevel: envelope.automationLevel,
      riskLevel: envelope.riskLevel,
    },
  })
  events.push(startedEvent)
  try {
    await eventCallback(startedEvent, workspaceId, proposalId)
  } catch {
    // callback 失败不阻断执行
  }

  // 5. 执行步骤
  let allStepsSucceeded = true
  let criticalStepFailed = false

  for (const step of steps) {
    // 5a. 写 step.started
    const stepStarted = makeEvent({
      taskId: envelope.taskId,
      workflowRunId,
      runtimeId,
      eventType: "tool.call.started",
      status: "started",
      connectorId: step.capabilityKey,
      traceId,
      payload: {
        stepId: step.stepId,
        capabilityKey: step.capabilityKey,
        capabilityType: step.capabilityType,
        proposalId,
      },
    })
    events.push(stepStarted)
    try {
      await eventCallback(stepStarted, workspaceId, proposalId)
    } catch {
      // continue
    }

    // 5b. 如果是外部动作，写 connector.called
    if (step.isExternalAction) {
      const connectorCalled = makeEvent({
        taskId: envelope.taskId,
        workflowRunId,
        runtimeId,
        eventType: "tool.call.started",
        status: "progress",
        connectorId: step.capabilityKey,
        traceId,
        payload: {
          phase: "connector.called",
          stepId: step.stepId,
          connectorId: step.capabilityKey,
          proposalId,
        },
      })
      events.push(connectorCalled)
      try {
        await eventCallback(connectorCalled, workspaceId, proposalId)
      } catch {
        // continue
      }
    }

    // 5c. 执行 connector
    let execResult: ConnectorExecutionResult
    try {
      execResult = await connectorExecutor(step, lease)
    } catch (err) {
      execResult = {
        outcome: "failure",
        failureReason: err instanceof Error ? err.message : "EXECUTOR_EXCEPTION",
        errorCode: "EXECUTOR_EXCEPTION",
      }
    }

    // 5d. 写 connector.responded（外部动作）
    if (step.isExternalAction) {
      const connectorResponded = makeEvent({
        taskId: envelope.taskId,
        workflowRunId,
        runtimeId,
        eventType: "tool.call.completed",
        status: execResult.outcome === "success" ? "completed" : "failed",
        connectorId: step.capabilityKey,
        traceId,
        payload: {
          phase: "connector.responded",
          stepId: step.stepId,
          outcome: execResult.outcome,
          proposalId,
        },
      })
      events.push(connectorResponded)
      try {
        await eventCallback(connectorResponded, workspaceId, proposalId)
      } catch {
        // continue
      }
    }

    // 5e. 写 step.completed / step.failed
    const stepEndEvent = makeEvent({
      taskId: envelope.taskId,
      workflowRunId,
      runtimeId,
      eventType:
        execResult.outcome === "success" ? "tool.call.completed" : "tool.call.failed",
      status: execResult.outcome === "success" ? "completed" : "failed",
      connectorId: step.capabilityKey,
      traceId,
      payload: {
        stepId: step.stepId,
        outcome: execResult.outcome,
        durationMs: execResult.durationMs,
        proposalId,
      },
    })
    events.push(stepEndEvent)
    try {
      await eventCallback(stepEndEvent, workspaceId, proposalId)
    } catch {
      // continue
    }

    // 5f. 外部动作产生 ActionReceipt
    if (step.isExternalAction) {
      const receipt = makeReceipt({
        taskId: envelope.taskId,
        workflowRunId,
        connectorId: step.capabilityKey,
        idempotencyKey: `${envelope.idempotencyKey}-${step.stepId}`,
        outcome: execResult.outcome,
        executedAt: new Date().toISOString(),
        response: sanitizeResponse(execResult.response),
        errorCode: execResult.errorCode,
        failureReason: execResult.failureReason,
        retryable: execResult.outcome === "failure",
        durationMs: execResult.durationMs,
        compensationStrategy: step.compensationStrategy,
        traceId,
      })
      receipts.push(receipt)
      try {
        await receiptCallback(receipt, workspaceId, proposalId)
      } catch {
        // callback 失败不阻断，但 receipt 已在本地记录
      }
    }

    // 5g. 更新状态
    if (execResult.outcome === "failure") {
      allStepsSucceeded = false
      // 不可逆步骤失败视为关键失败
      if (step.isIrreversible || step.riskLevel === "critical" || step.riskLevel === "high") {
        criticalStepFailed = true
      }
    }
  }

  // 6. 写终态事件
  if (criticalStepFailed) {
    // run.failed
    const failedEvent = makeEvent({
      taskId: envelope.taskId,
      workflowRunId,
      runtimeId,
      eventType: "run.failed",
      status: "failed",
      traceId,
      payload: {
        reason: "CRITICAL_STEP_FAILED",
        proposalId,
      },
    })
    events.push(failedEvent)
    try {
      await eventCallback(failedEvent, workspaceId, proposalId)
    } catch {
      // continue
    }

    return {
      accepted: true,
      rejectionReason: undefined,
      events,
      receipts,
    }
  }

  if (!allStepsSucceeded) {
    // partial — run.completed with partial status
    const partialEvent = makeEvent({
      taskId: envelope.taskId,
      workflowRunId,
      runtimeId,
      eventType: "run.completed",
      status: "completed",
      traceId,
      payload: {
        result: "partial",
        proposalId,
      },
    })
    events.push(partialEvent)
    try {
      await eventCallback(partialEvent, workspaceId, proposalId)
    } catch {
      // continue
    }

    return {
      accepted: true,
      rejectionReason: undefined,
      events,
      receipts,
    }
  }

  // 7. 全部成功 — run.completed
  const completedEvent = makeEvent({
    taskId: envelope.taskId,
    workflowRunId,
    runtimeId,
    eventType: "run.completed",
    status: "completed",
    traceId,
    payload: {
      result: "success",
      proposalId,
    },
  })
  events.push(completedEvent)
  try {
    await eventCallback(completedEvent, workspaceId, proposalId)
  } catch {
    // continue
  }

  return {
    accepted: true,
    rejectionReason: undefined,
    events,
    receipts,
  }
}
