/**
 * RuntimeApprovalPort 的 Prisma 实现（RP-06）与 M7/M8 Runtime 审批绑定。
 *
 * 提供：
 *   - runtimeApprovalPort：Hermes Runtime Pool 审批端口实现
 *   - RuntimeRiskyOperation 高风险操作枚举
 *   - requestRuntimeApproval / resolveRuntimeApproval / executeApprovedRuntimeAction
 *   - getRuntimeApprovalRequest / listRuntimeApprovalsByWorkspace / listPendingRuntimeApprovals
 *
 * @module apps/web
 */
import crypto from "crypto"
import type { RuntimeApprovalPort } from "@orrix/agent-os/runtime-pool"
import { ApprovalTriggerReason, type RuntimeLeaseRequest } from "@orrix/agent-os/event-contracts"
import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
// P0-F 修复：统一审批入口（替代 3 处 prisma.approvalCheckpoint.create 直写）
import { createApprovalCheckpoint } from "@/lib/server/approval"
import type { Prisma, RuntimeCompensationStatus } from "@/generated/prisma-v3/client"

/** 默认每 workspace 最大并发租约数（无 DB 字段时的 fallback） */
const DEFAULT_MAX_CONCURRENT_LEASES = parseInt(
  process.env["RUNTIME_POOL_MAX_CONCURRENT_LEASES"] ?? "5",
  10
)

/** 高风险 Runtime 操作枚举 */
export enum RuntimeRiskyOperation {
  /** Hermes 侧：跨租户隔离例外 */
  CROSS_TENANT_ISOLATION_EXCEPTION = "runtime.cross_tenant_isolation_exception",
  /** Hermes 侧：全局配额上调 */
  GLOBAL_QUOTA_INCREASE = "runtime.global_quota_increase",
  /** Hermes 侧：强制抢占独占租约 */
  FORCE_PREEMPT_EXCLUSIVE_LEASE = "runtime.force_preempt_exclusive_lease",
  /** Hermes 侧：手动终止健康 Runtime */
  MANUAL_TERMINATE_HEALTHY_RUNTIME = "runtime.manual_terminate_healthy_runtime",
  /** OpenClaw 侧：变更生产 Channel 凭据 */
  CHANGE_PRODUCTION_CHANNEL_CREDENTIAL = "openclaw.change_production_channel_credential",
  /** OpenClaw 侧：撤销已配对设备 */
  REVOKE_PAIRED_DEVICE = "openclaw.revoke_paired_device",
  /** OpenClaw 侧：修改 MCP 可信工具列表 */
  MODIFY_TRUSTED_MCP_TOOLS = "openclaw.modify_trusted_mcp_tools",
}

const HERMES_RISKY_OPS = new Set<string>([
  RuntimeRiskyOperation.CROSS_TENANT_ISOLATION_EXCEPTION,
  RuntimeRiskyOperation.GLOBAL_QUOTA_INCREASE,
  RuntimeRiskyOperation.FORCE_PREEMPT_EXCLUSIVE_LEASE,
  RuntimeRiskyOperation.MANUAL_TERMINATE_HEALTHY_RUNTIME,
])

const OPENCLAW_RISKY_OPS = new Set<string>([
  RuntimeRiskyOperation.CHANGE_PRODUCTION_CHANNEL_CREDENTIAL,
  RuntimeRiskyOperation.REVOKE_PAIRED_DEVICE,
  RuntimeRiskyOperation.MODIFY_TRUSTED_MCP_TOOLS,
])

const ALL_RISKY_OPS = new Set<string>([...HERMES_RISKY_OPS, ...OPENCLAW_RISKY_OPS])

/** 判断操作是否需要 Runtime 事前审批 */
export function requiresApproval(operationType: string): boolean {
  return ALL_RISKY_OPS.has(operationType)
}

/** 根据操作类型推导风险等级 */
export function deriveRiskLevel(operationType: string): "low" | "medium" | "high" | "critical" {
  switch (operationType) {
    case RuntimeRiskyOperation.CROSS_TENANT_ISOLATION_EXCEPTION:
    case RuntimeRiskyOperation.CHANGE_PRODUCTION_CHANNEL_CREDENTIAL:
      return "critical"
    case RuntimeRiskyOperation.GLOBAL_QUOTA_INCREASE:
      return "medium"
    default:
      return "high"
  }
}

/** 判断操作属于 Hermes 域还是 OpenClaw 域 */
export function getExecutionDomain(operationType: string): "hermes" | "openclaw" {
  if (OPENCLAW_RISKY_OPS.has(operationType)) return "openclaw"
  return "hermes"
}

// ============================================================
// 执行器 / 补偿器类型
// ============================================================

export interface RuntimeApprovalExecutorResult {
  success: boolean
  result?: Record<string, unknown>
  error?: string
}

export type RuntimeApprovalExecutor = (
  request: RuntimeApprovalRequest
) => Promise<RuntimeApprovalExecutorResult>

export type RuntimeApprovalCompensator = (
  request: RuntimeApprovalRequest,
  error: string
) => Promise<void>

// ============================================================
// RuntimeApprovalRequest 类型
// ============================================================

export interface RuntimeApprovalRequest {
  checkpointId: string
  operationType: string
  domain: "hermes" | "openclaw"
  workspaceId: string
  requestedBy: string
  requestedAt: Date
  expiresAt: Date
  status: string
  riskLevel: string
  automationLevel: string
  actionSummary: string
  payload: Record<string, unknown>
  decidedBy?: string | null
  decidedAt?: Date | null
  rejectionReason?: string | null
  executionResult?: Record<string, unknown> | null
  executionError?: string | null
  compensationStatus?: string | null
  compensationError?: string | null
  executedAt?: Date | null
  completedAt?: Date | null
  source: "db"
  /** 原始 ApprovalCheckpoint 记录（前端序列化需要） */
  checkpoint: Record<string, unknown>
}

type RuntimeExecutionRecord = {
  executionStatus: string
  executionResult: Prisma.JsonValue | Record<string, unknown> | null
  executionError: string | null
  compensationStatus: string | null
  compensationError: string | null
  executedAt: Date | null
  completedAt: Date | null
}

type ApprovalCheckpointRecord = {
  checkpointId: string
  workspaceId: string
  decision: string
  requestedAt: Date
  expiresAt: Date
  riskLevel: string
  automationLevel: string
  actionSummary: string
  inputSnapshot: unknown
  decidedBy?: string | null
  decidedAt?: Date | null
  rejectionReason?: string | null
  runtimeExecution?: RuntimeExecutionRecord | null
}

// ============================================================
// 内存态执行器注册表
// ============================================================

interface RegisteredHandlers {
  executor?: RuntimeApprovalExecutor
  compensator?: RuntimeApprovalCompensator
}

interface RegisteredRequest extends RegisteredHandlers {
  request: RuntimeApprovalRequest
}

const handlerRegistry = new Map<string, RegisteredRequest>()

function generateCheckpointId(): string {
  return `racp-${crypto.randomUUID()}`
}

function parseInputSnapshot(inputSnapshot: unknown): {
  operationType: string
  domain: "hermes" | "openclaw"
  requestedBy: string
  payload: Record<string, unknown>
} {
  if (typeof inputSnapshot === "string") {
    try {
      inputSnapshot = JSON.parse(inputSnapshot)
    } catch {
      inputSnapshot = {}
    }
  }
  const s = (inputSnapshot ?? {}) as Record<string, unknown>
  const operationType = typeof s.operationType === "string" ? s.operationType : "runtime.unknown"
  const domain = s.domain === "openclaw" ? "openclaw" : "hermes"
  const requestedBy = typeof s.requestedBy === "string" ? s.requestedBy : "system"
  const payload = (typeof s.payload === "object" && s.payload !== null
    ? s.payload
    : {}) as Record<string, unknown>
  return { operationType, domain, requestedBy, payload }
}

function getOperationTypeFromCheckpoint(cp: ApprovalCheckpointRecord): string {
  return parseInputSnapshot(cp.inputSnapshot).operationType
}

function computeRequestStatus(
  cp: ApprovalCheckpointRecord,
  exec: RuntimeExecutionRecord | null
): string {
  const decision = cp.decision
  if (decision === "rejected" || decision === "expired") return decision
  if (decision !== "approved") return decision || "pending"
  if (!exec) return "approved"
  const es = exec.executionStatus
  if (es === "executed" || es === "failed" || es === "executing") return es
  return "approved"
}

function mapToRuntimeApprovalRequest(
  cp: ApprovalCheckpointRecord,
  exec: RuntimeExecutionRecord | null,
  source: "db"
): RuntimeApprovalRequest {
  const parsed = parseInputSnapshot(cp.inputSnapshot)
  const status = computeRequestStatus(cp, exec)
  return {
    checkpointId: cp.checkpointId,
    operationType: parsed.operationType,
    domain: parsed.domain,
    workspaceId: cp.workspaceId,
    requestedBy: parsed.requestedBy,
    requestedAt: cp.requestedAt,
    expiresAt: cp.expiresAt,
    status,
    riskLevel: cp.riskLevel,
    automationLevel: cp.automationLevel,
    actionSummary: cp.actionSummary,
    payload: parsed.payload,
    decidedBy: cp.decidedBy ?? null,
    decidedAt: cp.decidedAt ?? null,
    rejectionReason: status === "rejected" ? (cp.rejectionReason ?? null) : null,
    executionResult: (exec?.executionResult as Record<string, unknown>) ?? null,
    executionError: exec?.executionError ?? null,
    compensationStatus: exec?.compensationStatus ?? "not_needed",
    compensationError: exec?.compensationError ?? null,
    executedAt: exec?.executedAt ?? null,
    completedAt: exec?.completedAt ?? null,
    source,
    checkpoint: cp,
  }
}

async function defaultExecutor(
  request: RuntimeApprovalRequest
): Promise<RuntimeApprovalExecutorResult> {
  const note =
    request.domain === "openclaw"
      ? "ORRIX Edge 默认占位执行"
      : "ORRIX Core 默认占位执行"
  return {
    success: true,
    result: {
      operationType: request.operationType,
      checkpointId: request.checkpointId,
      note,
    },
  }
}

// ============================================================
// 核心 API
// ============================================================

/**
 * 发起 Runtime 高风险操作审批请求。
 *
 * 仅允许 RuntimeRiskyOperation 枚举中的操作类型；非高风险操作会抛出错误。
 * 可选传入 executor / compensator，审批通过后由 executeApprovedRuntimeAction 调用。
 */
export async function requestRuntimeApproval(
  operationType: string,
  workspaceId: string,
  requestedBy: string,
  payload: Record<string, unknown>,
  executor?: RuntimeApprovalExecutor,
  compensator?: RuntimeApprovalCompensator
): Promise<RuntimeApprovalRequest> {
  if (!requiresApproval(operationType)) {
    throw new Error(`不在高风险操作清单中: ${operationType}`)
  }

  const domain = getExecutionDomain(operationType)
  const riskLevel = deriveRiskLevel(operationType)
  const automationLevel = "L3"
  const actionSummary = `Runtime ${operationType} 需要审批`
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000)
  const inputSnapshot = {
    operationType,
    domain,
    requestedBy,
    payload,
  }

  // P0-F.1 修复：经 createApprovalCheckpoint 统一入口（补全 APPROVAL_REQUESTED 审计 + 幂等查重）
  //   - triggerReason 用 ApprovalTriggerReason 枚举（manual.escalation）；描述文本移至 actionSummary
  //   - 统一入口内部自动写 AuditAction.APPROVAL_REQUESTED 审计（原直写后手动 writeAuditLog 已移除，避免重复）
  const cp = await createApprovalCheckpoint({
    workspaceId,
    riskLevel,
    automationLevel,
    actionSummary: `${actionSummary} | ${operationType} by ${requestedBy}`.slice(0, 200),
    triggerReason: ApprovalTriggerReason.MANUAL_ESCALATION,
    inputSnapshot,
    policySnapshotVersion: "1.0.0",
    expiresAt,
    creator: requestedBy,
  })
  const checkpointId = cp.checkpointId

  const exec = await prisma.runtimeApprovalExecution.create({
    data: {
      workspaceId,
      checkpointId,
      executionStatus: "pending",
    },
  })

  const request = mapToRuntimeApprovalRequest(cp, exec, "db")
  handlerRegistry.set(checkpointId, { request, executor, compensator })

  return request
}

/**
 * 审批人对 Runtime 审批检查点做出决策。
 */
export async function resolveRuntimeApproval(
  checkpointId: string,
  decision: "approved" | "rejected",
  decidedBy?: string,
  reason?: string
): Promise<{ status: string; rejectionReason?: string }> {
  const cp = await prisma.approvalCheckpoint.findUnique({
    where: { checkpointId },
  })
  if (!cp) {
    throw new Error(`未找到审批检查点: ${checkpointId}`)
  }
  if (cp.decision !== "pending") {
    throw new Error(`审批检查点 ${checkpointId} 已决策: ${cp.decision}`)
  }

  const now = new Date()
  const updatedCp = await prisma.approvalCheckpoint.update({
    where: { checkpointId },
    data: {
      decision,
      decidedBy: decidedBy ?? null,
      decidedAt: now,
      ...(decision === "rejected" && reason ? { actionSummary: `${cp.actionSummary} | 拒绝原因: ${reason}` } : {}),
    },
  })

  const execStatus = decision === "approved" ? "approved" : "rejected"
  await prisma.runtimeApprovalExecution.update({
    where: { checkpointId },
    data: { executionStatus: execStatus },
  })

  await writeAuditLog({
    actor: decidedBy ?? "system",
    action: decision === "approved" ? "approval.granted" : "approval.rejected",
    targetType: "runtime_approval",
    targetId: checkpointId,
    detail: decision === "rejected" && reason ? reason : `Runtime 审批决策: ${decision}`,
    riskLevel: cp.riskLevel === "critical" ? "high" : (cp.riskLevel as "low" | "medium" | "high"),
    workspaceId: cp.workspaceId,
  })

  const registered = handlerRegistry.get(checkpointId)
  if (registered) {
    registered.request.status = decision
    registered.request.decidedBy = decidedBy ?? null
    registered.request.decidedAt = now
    if (decision === "rejected") {
      registered.request.rejectionReason = reason ?? null
      handlerRegistry.delete(checkpointId)
    }
  }

  return {
    status: decision,
    ...(decision === "rejected" ? { rejectionReason: reason } : {}),
  }
}

/**
 * 执行已通过审批的 Runtime 操作。
 *
 * 调用方注册的 executor；未注册时回退到 domain 默认占位执行器。
 * 执行失败时调用 compensator（如有）。
 */
export async function executeApprovedRuntimeAction(
  checkpointId: string
): Promise<{ success: boolean; operationType?: string; result?: Record<string, unknown>; error?: string }> {
  const cp = await prisma.approvalCheckpoint.findUnique({
    where: { checkpointId },
  })
  if (!cp) {
    return { success: false, error: `未找到审批检查点: ${checkpointId}` }
  }
  if (cp.decision !== "approved") {
    return { success: false, error: `审批检查点 ${checkpointId} 状态为 ${cp.decision}` }
  }

  // 优先读取 DB 执行记录；若不存在（如 mock 场景或进程重启后注册表仍保留），
  // 从内存注册表重建合成执行记录。
  // 显式可空联合类型：后续 if (!exec) 分支会保证非空，避免 TS strict-null 误报。
  let exec: RuntimeExecutionRecord | null = await prisma.runtimeApprovalExecution.findUnique({
    where: { checkpointId },
  })
  if (!exec) {
    const registered = handlerRegistry.get(checkpointId)
    if (!registered || registered.request.status === "pending") {
      return { success: false, error: `未找到执行记录: ${checkpointId}` }
    }
    exec = {
      executionStatus: registered.request.status,
      executionResult: registered.request.executionResult ?? null,
      executionError: registered.request.executionError ?? null,
      compensationStatus: registered.request.compensationStatus ?? "not_needed",
      compensationError: registered.request.compensationError ?? null,
      executedAt: registered.request.executedAt ?? null,
      completedAt: registered.request.completedAt ?? null,
    }
  }

  if (exec.executionStatus === "executed") {
    return {
      success: true,
      operationType: getOperationTypeFromCheckpoint(cp),
      result: (exec.executionResult as Record<string, unknown>) ?? undefined,
    }
  }
  if (exec.executionStatus === "failed") {
    return {
      success: false,
      operationType: getOperationTypeFromCheckpoint(cp),
      error: exec.executionError ?? undefined,
    }
  }

  const operationType = getOperationTypeFromCheckpoint(cp)
  await prisma.runtimeApprovalExecution.update({
    where: { checkpointId },
    data: { executionStatus: "executing", executedAt: new Date() },
  })

  const request = mapToRuntimeApprovalRequest(cp, { ...exec, executionStatus: "executing" }, "db")
  const registered = handlerRegistry.get(checkpointId)
  let result: RuntimeApprovalExecutorResult

  if (registered) {
    registered.request.status = "executing"
  }

  try {
    if (registered?.executor) {
      result = await registered.executor(request)
    } else {
      result = await defaultExecutor(request)
    }
  } catch (err) {
    result = {
      success: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }

  const completedAt = new Date()
  if (result.success) {
    if (registered) {
      registered.request.status = "executed"
      registered.request.executionResult = result.result ?? null
      registered.request.completedAt = completedAt
    }
    await prisma.runtimeApprovalExecution.update({
      where: { checkpointId },
      data: {
        executionStatus: "executed",
        executionResult: (result.result ?? {}) as Prisma.InputJsonValue,
        completedAt,
      },
    })
    await writeAuditLog({
      actor: "system",
      action: "runtime.approval.executed",
      targetType: "runtime_approval",
      targetId: checkpointId,
      detail: `Runtime 审批操作执行成功: ${operationType}`,
      riskLevel: "low",
      workspaceId: cp.workspaceId,
    })
    return { success: true, operationType, result: result.result }
  }

  let compensationStatus: RuntimeCompensationStatus = "not_needed"
  let compensationError: string | null = null
  if (registered) {
    registered.request.status = "failed"
    registered.request.executionError = result.error ?? "执行失败"
    registered.request.completedAt = completedAt
  }
  if (registered?.compensator) {
    try {
      await registered.compensator(request, result.error ?? "执行失败")
      compensationStatus = "completed"
    } catch (compErr) {
      compensationStatus = "failed"
      compensationError = compErr instanceof Error ? compErr.message : String(compErr)
    }
  }
  if (registered) {
    registered.request.compensationStatus = compensationStatus
    registered.request.compensationError = compensationError
  }

  await prisma.runtimeApprovalExecution.update({
    where: { checkpointId },
    data: {
      executionStatus: "failed",
      executionError: result.error ?? "执行失败",
      compensationStatus,
      compensationError,
      completedAt,
    },
  })

  await writeAuditLog({
    actor: "system",
    action: "runtime.approval.execution_failed",
    targetType: "runtime_approval",
    targetId: checkpointId,
    detail: `Runtime 审批操作执行失败: ${operationType} | ${result.error ?? ""}`,
    riskLevel: "high",
    workspaceId: cp.workspaceId,
  })

  return { success: false, operationType, error: result.error }
}

/**
 * 查询单个 Runtime 审批请求（DB 重建，不依赖内存态）。
 */
export async function getRuntimeApprovalRequest(
  checkpointId: string
): Promise<RuntimeApprovalRequest | null> {
  const cp = await prisma.approvalCheckpoint.findUnique({
    where: { checkpointId },
    include: { runtimeExecution: true },
  })
  if (!cp) return null
  return mapToRuntimeApprovalRequest(cp, cp.runtimeExecution, "db")
}

interface ListRuntimeApprovalsOptions {
  status?:
    | "pending"
    | "approved"
    | "rejected"
    | "expired"
    | "executing"
    | "executed"
    | "failed"
  domain?: "hermes" | "openclaw"
  page?: number
  pageSize?: number
}

/**
 * 按工作区列出 Runtime 审批请求（DB 重建，不依赖内存态）。
 */
export async function listRuntimeApprovalsByWorkspace(
  workspaceId: string,
  options: ListRuntimeApprovalsOptions = {}
): Promise<{ requests: RuntimeApprovalRequest[]; total: number }> {
  const { status, domain, page = 1, pageSize = 20 } = options
  const cps = await prisma.approvalCheckpoint.findMany({
    where: { workspaceId },
    include: { runtimeExecution: true },
    orderBy: { requestedAt: "desc" },
  })

  let requests = cps.map((cp) => mapToRuntimeApprovalRequest(cp, cp.runtimeExecution, "db"))
  if (status) {
    requests = requests.filter((r) => r.status === status)
  }
  if (domain) {
    requests = requests.filter((r) => r.domain === domain)
  }

  const total = requests.length
  const start = (page - 1) * pageSize
  const paginated = requests.slice(start, start + pageSize)
  return { requests: paginated, total }
}

/**
 * 返回当前进程内存中 pending 状态的 Runtime 审批请求。
 *
 * 注意：此为同步接口，依赖内存态注册表；跨进程重启后请使用 listRuntimeApprovalsByWorkspace。
 */
export function listPendingRuntimeApprovals(): RuntimeApprovalRequest[] {
  return Array.from(handlerRegistry.values())
    .map((r) => r.request)
    .filter((r) => r.status === "pending")
}

// ============================================================
// RuntimeApprovalPort 实现（RP-06）
// ============================================================

export const runtimeApprovalPort: RuntimeApprovalPort = {
  async requestApproval(params) {
    // P0-F.2 修复：经 createApprovalCheckpoint 统一入口（补全 APPROVAL_REQUESTED 审计 + 幂等查重）
    const checkpoint = await createApprovalCheckpoint({
      workspaceId: params.workspaceId,
      triggerReason: ApprovalTriggerReason.MANUAL_ESCALATION,
      riskLevel: "medium",
      automationLevel: "L2",
      actionSummary: `Runtime ${params.operationType} 需要审批 | by ${params.requestedBy}`.slice(0, 200),
      inputSnapshot: params.payload,
      policySnapshotVersion: "1.0.0",
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      creator: params.requestedBy,
    })
    return { checkpointId: checkpoint.checkpointId, status: "pending" }
  },

  async checkLeaseQuota(request: RuntimeLeaseRequest) {
    const workspaceId = request.workspaceId

    const activeCount = await prisma.runtimeLease.count({
      where: {
        workspaceId,
        status: { in: ["granted", "sticky"] },
        expiresAt: { gt: new Date() },
      },
    })

    if (activeCount >= DEFAULT_MAX_CONCURRENT_LEASES) {
      // P0-F.3 修复：经 createApprovalCheckpoint 统一入口（补全 APPROVAL_REQUESTED 审计 + 幂等查重）
      const checkpoint = await createApprovalCheckpoint({
        workspaceId,
        triggerReason: ApprovalTriggerReason.MANUAL_ESCALATION,
        riskLevel: "medium",
        automationLevel: "L2",
        actionSummary: `Runtime 配额审批: 活跃 ${activeCount}/${DEFAULT_MAX_CONCURRENT_LEASES}`.slice(0, 200),
        inputSnapshot: {
          capabilityKey: request.capabilityKey,
          leaseMode: request.leaseMode,
          activeCount,
          quota: DEFAULT_MAX_CONCURRENT_LEASES,
        },
        policySnapshotVersion: "1.0.0",
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        creator: "system",
      })

      return {
        needsApproval: true,
        checkpointId: checkpoint.checkpointId,
        reason: `工作区并发租约已达上限 (${activeCount}/${DEFAULT_MAX_CONCURRENT_LEASES})`,
      }
    }

    return { needsApproval: false }
  },
}
