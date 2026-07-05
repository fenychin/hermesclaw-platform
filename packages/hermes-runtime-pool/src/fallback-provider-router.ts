/**
 * FallbackProviderRouter —— M9 阶段 Provider Fallback 路由决策
 *
 * 三域归属：Hermes Kernel（Harness Runtime 治理联动）
 *
 * 当主 provider / runtime 不可用时，按预设优先级路由到备用 provider。
 * 设计要点（参见任务清单与 CLAUDE.md §M9）：
 *
 * 1. **明确区分三类事件处理路径**（不能混为一谈）：
 *    - 自动可恢复故障（A 类）：心跳超时但进程仍存活 → 自动 fallback，不需审批
 *    - 需要人工介入（B 类）：连续 fallback 失败 / 无可用 provider → 报警不自动
 *    - 资源边界（C 类）：跨 workspace 借用 / 高成本 → 走 M7 审批链路
 *
 * 2. **30 秒窗口仅约束 A 类自动 fallback**，不阻塞 C 类的审批流；
 *    若发现 C 类也卡在审批中，说明风险分类错，需回头修正而非放宽指标。
 *
 * 3. **报警通道**复用现有机制：本包内仅定义接口，具体实现由 apps/web 层注入
 *    （保持 Runtime Pool 包的零依赖边界——CLAUDE.md §12.1）。
 *
 * @module hermes-runtime-pool
 */

import type {
  RuntimeIncident,
  RuntimeIncidentType,
  RuntimeIncidentSeverity,
} from "@hermesclaw/event-contracts"
import {
  decideFallback as decideFallbackInternal,
  IncidentClassification,
  FallbackStrategy,
  type FallbackDecision,
  type FallbackDecisionInput,
} from "./runtime-incident-monitor"

// ============================================================
// 公开类型（任务 3 验收）
// ============================================================

/** Provider 候选（含成本与 capability 信息）。 */
export interface ProviderCandidate {
  /** Provider ID。 */
  providerId: string
  /** 成本倍数（1.0 = 同成本；>1 表示更高成本）。 */
  costMultiplier: number
  /** 是否同 workspace（false 表示跨 workspace 借用资源）。 */
  sameWorkspace: boolean
  /** 当前是否可用（外部探测结果）。 */
  available: boolean
}

/** Fallback 路由决策输入。 */
export interface FallbackRouterInput {
  /** 当前主 provider ID（不可用）。 */
  primaryProviderId: string
  /** 候选 provider 列表。 */
  candidates: ProviderCandidate[]
  /** 当前 incident 严重度。 */
  severity: RuntimeIncidentSeverity
  /** 当前已经连续 fallback 失败次数。 */
  consecutiveFallbackFailures: number
  /** 关联 workspaceId。 */
  workspaceId: string
  /** 关联 runtimeId。 */
  runtimeId: string
  /** 关联租约 ID（可选）。 */
  leaseId?: string
}

/** Fallback 路由决策结果。 */
export interface FallbackRouterOutput {
  /** 事件分类。 */
  classification: IncidentClassification
  /** Fallback 策略。 */
  strategy: FallbackStrategy
  /** 选中的 provider（switch_provider 场景）。 */
  providerId?: string
  /** 决策原因（业务语言）。 */
  reason: string
  /** 是否需要审批（C 类场景）。 */
  requiresApproval: boolean
  /** 报警通道（critical/high 时触发）。 */
  alarmChannel?: "webhook" | "email" | "none"
}

/**
 * Fallback 执行结果上报（供调用方在执行完切换后调用）。
 */
export interface FallbackExecutionResult {
  /** 切换是否成功。 */
  success: boolean
  /** 切换到的 provider（成功时）。 */
  newProviderId?: string
  /** 失败原因。 */
  error?: string
  /** 切换耗时（毫秒）。 */
  durationMs?: number
}

/**
 * Fallback Provider Router —— 主入口。
 *
 * 决策流程：
 * 1. 调用 decideFallback（incident-monitor.ts 内部函数）得到分类与策略
 * 2. 标注 requiresApproval（C 类为 true）
 * 3. 标注 alarmChannel（critical/high 为 "webhook"）
 *
 * 调用方拿到 output 后：
 * - 若 requiresApproval=false：直接执行 fallback（写入 switchResult 到 incident）
 * - 若 requiresApproval=true：通过审批链路创建 ApprovalCheckpoint，等待用户批准
 *   后再执行（依赖前置任务 B 修复的审批 Executor 真实接线）
 */
export function routeFallback(input: FallbackRouterInput): FallbackRouterOutput {
  const decision: FallbackDecision = decideFallbackInternal({
    primaryProviderId: input.primaryProviderId,
    candidates: input.candidates,
    severity: input.severity,
    consecutiveFallbackFailures: input.consecutiveFallbackFailures,
  })

  return {
    classification: decision.classification,
    strategy: decision.strategy,
    providerId: decision.providerId,
    reason: decision.reason,
    requiresApproval: decision.classification === IncidentClassification.RESOURCE_BOUNDARY,
    alarmChannel: input.severity === "critical" || input.severity === "high"
      ? "webhook"
      : "none",
  }
}

/**
 * 构造 RuntimeIncident 输入（C 类场景触发审批前先记录 incident）。
 */
export function buildIncidentFromFallback(
  input: FallbackRouterInput,
  routerOutput: FallbackRouterOutput,
): {
  workspaceId: string
  runtimeId: string
  type: RuntimeIncidentType
  severity: RuntimeIncidentSeverity
  reason: string
  relatedLeaseId?: string
} {
  const type: RuntimeIncidentType = routerOutput.classification === IncidentClassification.RESOURCE_BOUNDARY
    ? "resource_boundary"
    : "heartbeat_timeout"

  return {
    workspaceId: input.workspaceId,
    runtimeId: input.runtimeId,
    type,
    severity: input.severity,
    reason: routerOutput.reason,
    relatedLeaseId: input.leaseId,
  }
}

/**
 * 构造 ApprovalCheckpoint 输入（C 类场景触发审批时使用）。
 *
 * 不直接创建 checkpoint——仅返回 payload，由调用方通过现有审批链路创建。
 * 复用 RuntimeRiskyOperation 中的 CROSS_TENANT_ISOLATION_EXCEPTION 表示
 * "跨 workspace 借用资源"，用 GLOBAL_QUOTA_INCREASE 表示 "高成本 provider 切换"。
 */
export function buildApprovalPayloadFromFallback(
  routerOutput: FallbackRouterOutput,
  input: FallbackRouterInput,
): {
  operationType:
    | "runtime.cross_tenant_isolation_exception"
    | "runtime.global_quota_increase"
  payload: Record<string, unknown>
} | null {
  if (routerOutput.classification !== IncidentClassification.RESOURCE_BOUNDARY) {
    return null
  }

  // 跨 workspace 借用 → CROSS_TENANT_ISOLATION_EXCEPTION
  // 高成本（costMultiplier > 1.5）→ GLOBAL_QUOTA_INCREASE
  const candidate = input.candidates.find((c) => c.providerId === routerOutput.providerId)
  const isCrossWorkspace = candidate && !candidate.sameWorkspace
  const isHighCost = candidate && candidate.costMultiplier > 1.5

  if (isCrossWorkspace) {
    return {
      operationType: "runtime.cross_tenant_isolation_exception",
      payload: {
        targetProviderId: routerOutput.providerId,
        targetWorkspaceId: candidate?.providerId,
        reason: routerOutput.reason,
      },
    }
  }
  if (isHighCost) {
    return {
      operationType: "runtime.global_quota_increase",
      payload: {
        newQuota: 1, // 一次性的配额提升
        costMultiplier: candidate?.costMultiplier,
        reason: routerOutput.reason,
      },
    }
  }
  return null
}

// 重新导出核心类型便于消费方使用单一入口
export {
  IncidentClassification,
  FallbackStrategy,
  type FallbackDecision,
  type FallbackDecisionInput,
} from "./runtime-incident-monitor"

// 显式声明（避免 d.ts 类型导入的循环依赖问题）
export type { RuntimeIncident }