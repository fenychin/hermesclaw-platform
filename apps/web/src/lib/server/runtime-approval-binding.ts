/**
 * Runtime 审批绑定 —— M7 阶段核心模块
 *
 * 三域归属：Harness Runtime（治理联动层）
 *
 * 将 Runtime Pool 的高风险操作接入 HermesClaw 现有 Approval/Rollback 治理机制。
 * 本模块是 Hermes 侧（进程内同步调用）和 OpenClaw 侧（CLI 异步操作）的
 * 统一审批桥接层，复用 approval.ts 的 createApprovalCheckpoint / decideApprovalCheckpoint，
 * 提供 Runtime 专用的执行回调和补偿逻辑。
 *
 * ## 关键设计决策
 *
 * 1. **审批必须是事前阻塞**：被判定为需要审批的操作，先创建 ApprovalCheckpoint
 *    (status=pending)，返回 pending 结果给调用方。底层 Runtime 方法在审批通过前
 *    不被调用。审批通过后在 onApproved 回调中执行真正的 Runtime 操作。
 *
 * 2. **区分 Hermes 侧和 OpenClaw 侧**：两者的执行范式完全不同：
 *    - Hermes 侧：RuntimePoolManager 方法调用是进程内的同步/异步函数调用，
 *      审批通过后直接调用即可
 *    - OpenClaw 侧：操作通过 spawnSync CLI 子进程完成，是异步的、有副作用的
 *      （可能修改配置文件），需要"事后确认"机制（读取配置/status 验证）
 *
 * 3. **不扩大审批范围**：正常的 createLease / 自动 reclaim 等自动化路径
 *    不需要审批。只有明确列为高风险的操作才走审批流程。
 *
 * ## 高风险操作分类
 *
 * ### Hermes 侧（RuntimePoolManager 方法）
 * - CROSS_TENANT_ISOLATION_EXCEPTION：跨租户隔离例外授予
 * - GLOBAL_QUOTA_INCREASE：Runtime Pool 全局配额上调
 * - FORCE_PREEMPT_EXCLUSIVE_LEASE：强制抢占其他租户的 exclusive 租约
 * - MANUAL_TERMINATE_HEALTHY_RUNTIME：手动 terminate 健康的 runtime 实例
 *
 * ### OpenClaw 侧（CLI 子进程操作）
 * - CHANGE_PRODUCTION_CHANNEL_CREDENTIAL：变更生产 Channel 凭据配置
 * - REVOKE_PAIRED_DEVICE：撤销已配对设备
 * - MODIFY_TRUSTED_MCP_TOOLS：变更 MCP Server 注册表中的可信工具列表
 *
 * ### 不需要审批（保持自动化）
 * - 正常的 createLease / invoke 流程
 * - 心跳超时触发的自动 reclaim（故障恢复，非主动决策）
 * - drainInstance 用于正常滚动更新
 * - 正常的 Channel 消息收发
 * - Gateway health/status 查询
 *
 * @module apps/web
 */

import crypto from "crypto"
import {
  createApprovalCheckpoint,
  decideApprovalCheckpoint,
  HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS,
} from "@/lib/server/approval"
import { writeAuditLog } from "@/lib/server/audit"
import { AuditAction } from "@hermesclaw/event-contracts"
import type {
  HumanApprovalCheckpoint,
  RiskLevel,
  AutomationLevel,
} from "@hermesclaw/event-contracts"

// ============================================================
// 常量
// ============================================================

/** Runtime 审批请求默认有效期（24 小时）。 */
export const RUNTIME_APPROVAL_EXPIRY_MS = HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS

/** 审批回调超时（10 分钟），超时后视为失败并触发补偿。 */
export const RUNTIME_APPROVAL_CALLBACK_TIMEOUT_MS = 10 * 60 * 1000

// ============================================================
// 枚举：Runtime 高风险操作
// ============================================================

/**
 * RuntimeRiskyOperation —— 需要审批的 Runtime 高风险操作枚举。
 *
 * 分为 Hermes 侧（进程内 RuntimePoolManager 方法）和
 * OpenClaw 侧（CLI 子进程操作）两个子集。
 */
export const RuntimeRiskyOperation = {
  // ── Hermes 侧（RuntimePoolManager 进程内操作）──
  /** 跨租户隔离例外授予：允许 workspace A 的 agent 访问 workspace B 的 capability。 */
  CROSS_TENANT_ISOLATION_EXCEPTION: "runtime.cross_tenant_isolation_exception",
  /** Runtime Pool 全局配额上调：增加 workspace 级别的最大 runtime 实例数。 */
  GLOBAL_QUOTA_INCREASE: "runtime.global_quota_increase",
  /** 强制抢占其他租户的 exclusive 租约。 */
  FORCE_PREEMPT_EXCLUSIVE_LEASE: "runtime.force_preempt_exclusive_lease",
  /** 手动 terminate 健康的 runtime 实例（非故障回收）。 */
  MANUAL_TERMINATE_HEALTHY_RUNTIME: "runtime.manual_terminate_healthy_runtime",

  // ── OpenClaw 侧（CLI 子进程操作）──
  /** 变更生产环境 Channel 凭据配置。 */
  CHANGE_PRODUCTION_CHANNEL_CREDENTIAL: "openclaw.change_production_channel_credential",
  /** 撤销已配对设备。 */
  REVOKE_PAIRED_DEVICE: "openclaw.revoke_paired_device",
  /** 变更 MCP Server 注册表中的可信工具列表。 */
  MODIFY_TRUSTED_MCP_TOOLS: "openclaw.modify_trusted_mcp_tools",
} as const

export type RuntimeRiskyOperation = (typeof RuntimeRiskyOperation)[keyof typeof RuntimeRiskyOperation]

/** 操作所属执行域。 */
export type ExecutionDomain = "hermes" | "openclaw"

/**
 * 判断操作属于哪个执行域。
 */
export function getExecutionDomain(operation: RuntimeRiskyOperation): ExecutionDomain {
  if (operation.startsWith("runtime.")) return "hermes"
  if (operation.startsWith("openclaw.")) return "openclaw"
  // 安全默认值
  return "hermes"
}

/**
 * 判断一个操作是否需要审批。
 *
 * 只有明确列出的高风险操作才需要审批；其他所有操作自动放行。
 */
export function requiresApproval(operation: string): operation is RuntimeRiskyOperation {
  return Object.values(RuntimeRiskyOperation).includes(operation as RuntimeRiskyOperation)
}

/**
 * 根据操作类型推导风险等级。
 */
export function deriveRiskLevel(operation: RuntimeRiskyOperation): RiskLevel {
  switch (operation) {
    case RuntimeRiskyOperation.CROSS_TENANT_ISOLATION_EXCEPTION:
      return "critical" // 跨租户隔离例外是最危险的
    case RuntimeRiskyOperation.FORCE_PREEMPT_EXCLUSIVE_LEASE:
      return "high"
    case RuntimeRiskyOperation.GLOBAL_QUOTA_INCREASE:
      return "medium"
    case RuntimeRiskyOperation.MANUAL_TERMINATE_HEALTHY_RUNTIME:
      return "high"
    case RuntimeRiskyOperation.CHANGE_PRODUCTION_CHANNEL_CREDENTIAL:
      return "critical" // 凭据变更涉及外部系统安全
    case RuntimeRiskyOperation.REVOKE_PAIRED_DEVICE:
      return "high"
    case RuntimeRiskyOperation.MODIFY_TRUSTED_MCP_TOOLS:
      return "high"
    default:
      return "high"
  }
}

/**
 * 根据风险等级推导自动化等级阈值。
 * L3 → 高风险需审批；L4 → 默认禁止（仅可证明安全的场景）。
 */
export function deriveAutomationLevel(riskLevel: RiskLevel): AutomationLevel {
  if (riskLevel === "critical") return "L4"
  return "L3"
}

// ============================================================
// 审批请求数据结构
// ============================================================

/**
 * RuntimeApprovalRequest —— Runtime 高风险操作的审批请求。
 *
 * 扩展了 HumanApprovalCheckpoint 的字段，增加了 Runtime 操作特有的
 * 执行域、操作类型快照、payload 等字段。
 */
export interface RuntimeApprovalRequest {
  /** 关联的审批检查点 ID（复用 ApprovalCheckpoint.checkpointId）。 */
  checkpointId: string
  /** 审批检查点（来自 approval.ts 的 HumanApprovalCheckpoint）。 */
  checkpoint: HumanApprovalCheckpoint
  /** 操作类型。 */
  operationType: RuntimeRiskyOperation
  /** 执行域。 */
  domain: ExecutionDomain
  /** 发起者。 */
  requestedBy: string
  /** 工作区 ID。 */
  workspaceId: string
  /** 发起时间。 */
  requestedAt: Date
  /** 审批过期时间。 */
  expiresAt: Date
  /** 操作的具体参数快照（审批通过后用于执行）。 */
  payload: Record<string, unknown>
  /** 当前状态。 */
  status: "pending" | "approved" | "rejected" | "expired" | "executing" | "executed" | "failed"
  /** 审批人（审批后）。 */
  decidedBy?: string
  /** 审批时间（审批后）。 */
  decidedAt?: Date
  /** 拒绝原因（拒绝时）。 */
  rejectionReason?: string
  /** 执行结果（执行后）。 */
  executionResult?: Record<string, unknown>
  /** 执行错误（失败时）。 */
  executionError?: string
}

// ============================================================
// 审批前置拦截 — 核心函数
// ============================================================

/**
 * 审批操作执行回调类型。
 *
 * Hermes 侧：直接调用 RuntimePoolManager 方法（同步/异步均可控）。
 * OpenClaw 侧：通过 CLI 子进程执行操作，返回结果。
 */
export type RuntimeApprovalExecutor = (
  request: RuntimeApprovalRequest,
) => Promise<{ success: boolean; result?: Record<string, unknown>; error?: string }>

/**
 * 审批操作补偿回调类型（Rollback 联动）。
 *
 * 审批通过后执行，但执行结果出现异常时调用。
 * Hermes 侧：撤销租约状态变更。
 * OpenClaw 侧：恢复配置文件快照。
 */
export type RuntimeApprovalCompensator = (
  request: RuntimeApprovalRequest,
  error: string,
) => Promise<void>

/**
 * 发起一个 Runtime 高风险操作的审批请求。
 *
 * 这是"事前阻塞"的关键入口——调用此函数后，底层 Runtime 操作不会立即执行，
 * 而是先创建审批检查点，返回 pending 状态。调用方必须等待审批通过后，
 * 由回调机制触发真正的执行。
 *
 * @param operationType - 操作类型
 * @param workspaceId - 工作区 ID
 * @param requestedBy - 发起者（用户ID或系统标识）
 * @param payload - 操作参数快照
 * @param executor - 审批通过后的执行回调
 * @param compensator - 执行失败后的补偿回调
 * @returns 审批请求（status=pending）
 * @throws 如果 operationType 不需要审批（调用方应先检查 requiresApproval）
 */
export async function requestRuntimeApproval(
  operationType: RuntimeRiskyOperation,
  workspaceId: string,
  requestedBy: string,
  payload: Record<string, unknown>,
  executor?: RuntimeApprovalExecutor,
  compensator?: RuntimeApprovalCompensator,
): Promise<RuntimeApprovalRequest> {
  // 安全断言：只有明确列出的高风险操作才能走审批
  if (!requiresApproval(operationType)) {
    throw new Error(
      `操作 "${operationType}" 不在高风险操作清单中，不应触发审批。` +
      `如果你认为此操作应该需要审批，请先将其加入 RuntimeRiskyOperation 枚举。`
    )
  }

  const riskLevel = deriveRiskLevel(operationType)
  const automationLevel = deriveAutomationLevel(riskLevel)
  const domain = getExecutionDomain(operationType)
  const checkpointId = `racp-${crypto.randomUUID()}`

  // 1. 创建审批检查点（复用 approval.ts 通用服务）
  const checkpoint = await createApprovalCheckpoint({
    checkpointId,
    workspaceId,
    triggerReason: riskLevel === "critical" ? "risk.level.critical" : "risk.level.high",
    riskLevel,
    automationLevel,
    actionSummary: buildActionSummary(operationType, domain, payload),
    inputSnapshot: {
      operationType,
      domain,
      payload,
      requestedBy,
    },
    policySnapshotVersion: "1.0.0",
    expiresAt: new Date(Date.now() + RUNTIME_APPROVAL_EXPIRY_MS),
    creator: requestedBy,
  })

  // 2. 构建 Runtime 审批请求
  const request: RuntimeApprovalRequest = {
    checkpointId,
    checkpoint,
    operationType,
    domain,
    requestedBy,
    workspaceId,
    requestedAt: new Date(),
    expiresAt: checkpoint.expiresAt,
    payload,
    status: "pending",
  }

  // 2b. 注册审批请求到内存态注册表（resolveRuntimeApproval 依赖此注册表查找请求）
  approvalRegistry.set(checkpointId, request)

  // 3. 注册执行回调和补偿回调（内存态注册表）
  if (executor) {
    registerExecutor(checkpointId, executor)
  }
  if (compensator) {
    registerCompensator(checkpointId, compensator)
  }

  // 4. 写入专属审计日志
  await writeAuditLog({
    actor: requestedBy,
    action: "approval.requested",
    targetType: "runtime-approval",
    targetId: checkpointId,
    detail: `Runtime 审批请求: ${buildActionSummary(operationType, domain, payload)}`,
    riskLevel: riskLevel === "critical" ? "high" : "medium",
    workspaceId,
    contextSnapshot: { checkpointId, operationType, domain, payload },
  })

  return request
}

/**
 * 处理审批决策（通过/拒绝）。
 *
 * 此函数应在审批人做出决策后调用（通常由 API Route 触发）。
 * 它委托给 approval.ts 的 decideApprovalCheckpoint，然后根据决策结果
 * 触发对应的执行回调或更新状态。
 *
 * @param checkpointId - 审批检查点 ID
 * @param decision - 审批决策
 * @param decidedBy - 审批人
 * @param reason - 拒绝原因（拒绝时必填）
 * @returns 更新后的 RuntimeApprovalRequest
 */
export async function resolveRuntimeApproval(
  checkpointId: string,
  decision: "approved" | "rejected",
  decidedBy: string,
  reason?: string,
): Promise<RuntimeApprovalRequest> {
  // 1. 查找内存态回调注册表
  const storedRequest = approvalRegistry.get(checkpointId)
  if (!storedRequest) {
    throw new Error(`Runtime 审批请求未找到: ${checkpointId}。审批注册表可能因进程重启丢失。`)
  }

  // 2. 委托通用审批服务做出决策
  const checkpoint = await decideApprovalCheckpoint(
    checkpointId,
    decision,
    decidedBy,
    reason,
  )

  // 3. 更新内存态请求
  storedRequest.checkpoint = checkpoint
  storedRequest.decidedBy = decidedBy
  storedRequest.decidedAt = new Date()

  if (decision === "rejected") {
    storedRequest.status = "rejected"
    storedRequest.rejectionReason = reason
    // 清理回调（拒绝后不需要执行）
    approvalRegistry.delete(checkpointId)
    return storedRequest
  }

  // 4. 审批通过 → 执行
  storedRequest.status = "approved"
  return storedRequest
}

/**
 * 执行审批通过后的 Runtime 操作。
 *
 * 此函数在审批通过后调用，根据执行域分发到不同的执行路径。
 *
 * @param checkpointId - 审批检查点 ID
 * @returns 执行结果
 */
export async function executeApprovedRuntimeAction(
  checkpointId: string,
): Promise<{ success: boolean; result?: Record<string, unknown>; error?: string }> {
  const storedRequest = approvalRegistry.get(checkpointId)
  if (!storedRequest) {
    return { success: false, error: `Runtime 审批请求未找到: ${checkpointId}` }
  }

  if (storedRequest.status !== "approved") {
    return { success: false, error: `审批请求状态为 ${storedRequest.status}，不能执行` }
  }

  const executor = executorRegistry.get(checkpointId)
  if (!executor) {
    storedRequest.status = "failed"
    storedRequest.executionError = "未注册执行回调"
    return { success: false, error: "未注册执行回调" }
  }

  storedRequest.status = "executing"

  try {
    const result = await executor(storedRequest)

    if (result.success) {
      storedRequest.status = "executed"
      storedRequest.executionResult = result.result
    } else {
      storedRequest.status = "failed"
      storedRequest.executionError = result.error
      // 触发补偿
      await triggerCompensation(storedRequest, result.error ?? "执行失败")
    }

    return result
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err)
    storedRequest.status = "failed"
    storedRequest.executionError = errorMsg
    // 触发补偿
    await triggerCompensation(storedRequest, errorMsg)
    return { success: false, error: errorMsg }
  }
}

// ============================================================
// 内存态回调注册表
//
// 设计说明：
// - 注册表是进程内存态的（Map），进程重启后丢失
// - 审批请求通常有 24h 有效期，在生产环境中需要持久化注册表
//   （M7+ 可迁移到 Prisma RuntimeApproval 表）
// - 当前的 Map 实现在单进程部署下足够可靠
// ============================================================

/** 审批请求注册表（checkpointId → RuntimeApprovalRequest）。 */
const approvalRegistry = new Map<string, RuntimeApprovalRequest>()

/** 执行回调注册表。 */
const executorRegistry = new Map<string, RuntimeApprovalExecutor>()

/** 补偿回调注册表。 */
const compensatorRegistry = new Map<string, RuntimeApprovalCompensator>()

function registerExecutor(checkpointId: string, executor: RuntimeApprovalExecutor): void {
  executorRegistry.set(checkpointId, executor)
}

function registerCompensator(checkpointId: string, compensator: RuntimeApprovalCompensator): void {
  compensatorRegistry.set(checkpointId, compensator)
}

/**
 * 触发补偿（Rollback 联动）。
 */
async function triggerCompensation(
  request: RuntimeApprovalRequest,
  error: string,
): Promise<void> {
  const compensator = compensatorRegistry.get(request.checkpointId)
  if (!compensator) {
    console.warn(`[RuntimeApproval] 未注册补偿回调，无法回滚: ${request.checkpointId}`)
    return
  }

  try {
    await compensator(request, error)
    await writeAuditLog({
      actor: "system",
      action: "proposal.rollback",
      targetType: "runtime-approval",
      targetId: request.checkpointId,
      detail: `Runtime 审批操作补偿已执行: ${request.operationType}，原因: ${error}`,
      riskLevel: "high",
      workspaceId: request.workspaceId,
      contextSnapshot: {
        checkpointId: request.checkpointId,
        operationType: request.operationType,
        error,
      },
    })
  } catch (compErr) {
    console.error(`[RuntimeApproval] 补偿执行失败: ${request.checkpointId}`, compErr)
  }
}

// ============================================================
// 查询辅助函数
// ============================================================

/**
 * 根据 checkpointId 查询审批请求（优先内存态，fallback DB）。
 */
export async function getRuntimeApprovalRequest(
  checkpointId: string,
): Promise<RuntimeApprovalRequest | null> {
  // 优先查内存态
  const mem = approvalRegistry.get(checkpointId)
  if (mem) return mem

  // Fallback：从 DB 查询（进程重启后的恢复场景）
  const { getApprovalCheckpoint } = await import("@/lib/server/approval")
  // 这里需要 workspaceId，但我们没有存储 workspaceId 的单独映射表
  // 在 M7 MVP 阶段，如果内存态丢失，返回 null
  // M7+ 可扩展为从 checkpoint.inputSnapshot 重建
  return null
}

/**
 * 列出所有待审批的 Runtime 审批请求（内存态）。
 */
export function listPendingRuntimeApprovals(): RuntimeApprovalRequest[] {
  return Array.from(approvalRegistry.values()).filter((r) => r.status === "pending")
}

// ============================================================
// 辅助函数
// ============================================================

/**
 * 构建人类可读的操作摘要。
 */
function buildActionSummary(
  operationType: RuntimeRiskyOperation,
  domain: ExecutionDomain,
  payload: Record<string, unknown>,
): string {
  const domainLabel = domain === "hermes" ? "Hermes Runtime" : "OpenClaw Gateway"
  switch (operationType) {
    case RuntimeRiskyOperation.CROSS_TENANT_ISOLATION_EXCEPTION:
      return `[${domainLabel}] 跨租户隔离例外：允许 workspace 访问其他租户的能力 (target=${payload.targetWorkspaceId ?? "未指定"})`
    case RuntimeRiskyOperation.GLOBAL_QUOTA_INCREASE:
      return `[${domainLabel}] 全局配额上调：workspace 最大 runtime 实例数增加 (newQuota=${payload.newQuota ?? "未指定"})`
    case RuntimeRiskyOperation.FORCE_PREEMPT_EXCLUSIVE_LEASE:
      return `[${domainLabel}] 强制抢占独占租约：终止其他租户的活跃租约 (targetLeaseId=${payload.targetLeaseId ?? "未指定"})`
    case RuntimeRiskyOperation.MANUAL_TERMINATE_HEALTHY_RUNTIME:
      return `[${domainLabel}] 手动终止健康实例：terminate runtime (runtimeId=${payload.runtimeId ?? "未指定"})`
    case RuntimeRiskyOperation.CHANGE_PRODUCTION_CHANNEL_CREDENTIAL:
      return `[${domainLabel}] 变更生产 Channel 凭据 (channel=${payload.channel ?? "未指定"})`
    case RuntimeRiskyOperation.REVOKE_PAIRED_DEVICE:
      return `[${domainLabel}] 撤销已配对设备 (deviceId=${payload.deviceId ?? "未指定"})`
    case RuntimeRiskyOperation.MODIFY_TRUSTED_MCP_TOOLS:
      return `[${domainLabel}] 变更可信 MCP 工具列表 (serverName=${payload.serverName ?? "未指定"})`
    default:
      return `[${domainLabel}] ${operationType}`
  }
}

// ============================================================
// 工厂函数
// ============================================================

/**
 * 创建 Runtime 审批绑定实例（包含所有必要的回调注册）。
 *
 * @param hermesExecutor - Hermes 侧操作执行器（可选，如果不需要 Hermes 侧审批）
 * @param openclawExecutor - OpenClaw 侧操作执行器（可选，如果不需要 OpenClaw 侧审批）
 */
export function createRuntimeApprovalBinding(options: {
  hermesExecutor?: RuntimeApprovalExecutor
  hermesCompensator?: RuntimeApprovalCompensator
  openclawExecutor?: RuntimeApprovalExecutor
  openclawCompensator?: RuntimeApprovalCompensator
}) {
  return {
    /**
     * 发起 Hermes 侧审批请求。
     */
    requestHermesApproval: (
      operationType: RuntimeRiskyOperation,
      workspaceId: string,
      requestedBy: string,
      payload: Record<string, unknown>,
    ) =>
      requestRuntimeApproval(
        operationType,
        workspaceId,
        requestedBy,
        payload,
        options.hermesExecutor,
        options.hermesCompensator,
      ),

    /**
     * 发起 OpenClaw 侧审批请求。
     */
    requestOpenClawApproval: (
      operationType: RuntimeRiskyOperation,
      workspaceId: string,
      requestedBy: string,
      payload: Record<string, unknown>,
    ) =>
      requestRuntimeApproval(
        operationType,
        workspaceId,
        requestedBy,
        payload,
        options.openclawExecutor,
        options.openclawCompensator,
      ),

    /** 暴露注册表用于测试和查询。 */
    getRegistry: () => approvalRegistry,
  }
}
