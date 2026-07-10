/**
 * @hermesclaw/hermes-kernel — Budget Quota Pure Checker
 *
 * 三域归属：Hermes / Governance
 *
 * Stage 1 P0：
 *   纯函数判定器，输入 BudgetPolicy + 当前 usage 快照 + kind，输出 BudgetDecision。
 *   不依赖 Prisma / Next.js / 环境读取 / 任何外部副作用；可在服务端任意上下文调用，
 *   包括但不限于 Route Handler、hermes-kernel 内部、event-contracts 测试。
 *
 * P0 边界：
 *   - 不实现 usage ledger（持久化计数器）
 *   - 不实现并发 reservation / token 扣减
 *   - 不实现实时查询 usage（必须由调用方传入 usage 快照）
 *   - P0 onboarding 不调用本函数（仅在 P1 真实 LLM / connector 路径前置接入）
 *
 * P1 接入点（设计预留）：
 *   - /lib/server/llm-provider.ts 真实 LLM 调用前
 *   - packages/openclaw-adapter/src/connector-executor.ts connector dispatch 前
 *   - /api/cron/user-cron-tick 等批量触发器
 */

import type { BudgetKind } from "@hermesclaw/event-contracts"

export interface BudgetPolicy {
  /** 单日内允许派发的任务总数 */
  dailyTaskQuota: number
  /** 单日内允许的真实 LLM 调用次数（必须落在 llmNodeWhitelist 内） */
  dailyRealLlmCallQuota: number
  /** 单日内允许的外部 connector 调用次数 */
  connectorCallQuota: number
  /** 允许调用真实模型的 Workflow 节点类型清单（kind=real_llm_call 时校验） */
  llmNodeWhitelist: string[]
}

export interface BudgetUsageSnapshot {
  /** 当前已派发的任务数 */
  taskCount: number
  /** 当前已发生的真实 LLM 调用次数 */
  realLlmCallCount: number
  /** 当前已发生的 connector 调用次数 */
  connectorCallCount: number
}

export type BudgetDegradedReason =
  /** 无 BudgetPolicy（policy 为 null）—— P0 默认不阻断 */
  | "no_policy"
  /** 配额耗尽（usage >= quota） */
  | "quota_exhausted"
  /** 真实 LLM 调用节点不在白名单 */
  | "node_not_whitelisted"

export interface BudgetDecision {
  /** 是否允许执行 */
  allowed: boolean
  /** 是否进入降级模式（不报错，但前端须明示"演示降级"） */
  degraded: boolean
  /** 决策原因（成功 / 降级 / 拒绝） */
  reason: "ok" | BudgetDegradedReason
  /** 当前已用量 */
  currentUsage: number
  /** 当前配额 */
  quota: number
  /** 仅 kind="real_llm_call" 时返回：白名单是否允许该 nodeType */
  nodeWhitelisted?: boolean
}

/**
 * 检查预算是否允许当前动作。
 *
 * 关键设计：
 *   - policy 为 null → { allowed: true, degraded: false }（无策略时不阻断；P0 onboarding 友好）
 *   - quota=0 且 usage=0 → 仍允许（quota_exhausted 仅在 usage >= quota 且 quota > 0 时触发）
 *   - kind=real_llm_call 且节点不在白名单 → degraded=true 且 allowed=false
 *   - 任何 quota=0 且 usage>=0 的组合 → degraded=true 且 allowed=false（quota_exhausted）
 *
 * @param policy BudgetPolicy 或 null（无策略）
 * @param usage 当前 usage 快照
 * @param kind   task | real_llm_call | connector_call
 * @param nodeType 仅 kind=real_llm_call 时必填；用于白名单匹配
 */
export function checkBudget(
  policy: BudgetPolicy | null,
  usage: BudgetUsageSnapshot,
  kind: BudgetKind,
  nodeType?: string,
): BudgetDecision {
  // 无策略 → 不阻断（P0 onboarding 不引入策略负担）
  if (!policy) {
    return {
      allowed: true,
      degraded: false,
      reason: "no_policy",
      currentUsage: 0,
      quota: Number.POSITIVE_INFINITY,
    }
  }

  // 按 kind 选择对应 quota + 当前 usage
  let quota: number
  let current: number
  switch (kind) {
    case "task":
      quota = policy.dailyTaskQuota
      current = usage.taskCount
      break
    case "real_llm_call":
      quota = policy.dailyRealLlmCallQuota
      current = usage.realLlmCallCount
      break
    case "connector_call":
      quota = policy.connectorCallQuota
      current = usage.connectorCallCount
      break
    default: {
      const exhaustive: never = kind
      throw new Error(`Unknown BudgetKind: ${exhaustive as string}`)
    }
  }

  // 真实 LLM 调用前置白名单校验
  if (kind === "real_llm_call") {
    const nodeWhitelisted =
      typeof nodeType === "string" && policy.llmNodeWhitelist.includes(nodeType)
    if (!nodeWhitelisted) {
      return {
        allowed: false,
        degraded: true,
        reason: "node_not_whitelisted",
        currentUsage: current,
        quota,
        nodeWhitelisted: false,
      }
    }
    // 白名单通过 → 继续配额检查
    return {
      allowed: current < quota,
      degraded: current >= quota,
      reason: current >= quota ? "quota_exhausted" : "ok",
      currentUsage: current,
      quota,
      nodeWhitelisted: true,
    }
  }

  // task / connector_call：仅配额检查
  return {
    allowed: current < quota,
    degraded: current >= quota,
    reason: current >= quota ? "quota_exhausted" : "ok",
    currentUsage: current,
    quota,
  }
}

/**
 * 便捷工厂：构造一个"空 usage"快照。
 * 调用方应自行维护真实 usage ledger；P1 才实化。
 */
export function emptyBudgetUsage(): BudgetUsageSnapshot {
  return {
    taskCount: 0,
    realLlmCallCount: 0,
    connectorCallCount: 0,
  }
}