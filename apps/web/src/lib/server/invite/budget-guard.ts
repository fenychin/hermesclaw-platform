/**
 * 预算守卫服务 —— 在执行路径前置检查 BudgetPolicy
 *
 * 三域归属：Hermes / Governance
 *
 * 接入点：
 *   1. WorkflowRun 执行前（runtime-engine.ts fast-fail 路径）
 *   2. Skill 节点 LLM 调用前（skill-executor.ts）
 *   3. onboarding/start 路由
 *
 * 设计原则：
 *   - 调用 @orrix/agent-os/kernel 的 checkBudget 纯函数做判定
 *   - 使用 AuditLog 统计当日 usage 快照（task / real_llm_call / connector_call）
 *   - 预算检查失败时 fast-fail，不走重试（AGENTS.md §3.5 Fast-fail 契约）
 *   - 降级路径参照 AGENTS.md §9.4：输出标记 mode: "db-fallback"
 */

import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import type { BudgetKind } from "@orrix/agent-os/event-contracts"
import {
  checkBudget,
  type BudgetPolicy,
  type BudgetUsageSnapshot,
  type BudgetDecision,
} from "@orrix/agent-os/kernel"

// ---- 类型定义 ----

export interface BudgetGuardContext {
  workspaceId: string
  /** 从 binding → campaign 推导；缺失时回退到 workspace 默认策略 */
  campaignId?: string
  kind: BudgetKind
  /** 仅 kind=real_llm_call 时有意义：当前节点类型，用于白名单匹配 */
  nodeType?: string
  /** 可选：关联的 workflowRunId（写入审计顶层字段，§3.5 四层日志链） */
  workflowRunId?: string
  /** 可选：操作者标识 */
  actor?: string
}

export interface BudgetGuardResult {
  allowed: boolean
  degraded: boolean
  reason: string
  decision?: BudgetDecision
}

// ---- 自定义错误 ----

/**
 * 预算配额耗尽异常。
 *
 * 被抛出后必须被 runtime-engine 的 fast-fail 路径捕获，
 * 跳过常规容错重试（AGENTS.md §3.5 Fast-fail 契约）。
 */
export class BudgetExhaustedError extends Error {
  constructor(
    public readonly workspaceId: string,
    public readonly kind: BudgetKind,
    message: string,
  ) {
    super(message)
    this.name = "BudgetExhaustedError"
  }
}

// ---- 内部工具 ----

/**
 * 查询与 workspace / campaign 关联的 BudgetPolicy。
 *
 * 查找顺序：
 *   1. campaignId 提供时：InviteCampaign → budgetPolicyId → BudgetPolicy
 *   2. 回退：workspace 下的 isDefault=true 策略
 *   3. 均无：返回 null（checkBudget 对 null policy 返回 allowed=true）
 */
async function resolveBudgetPolicy(
  workspaceId: string,
  campaignId?: string,
): Promise<BudgetPolicy | null> {
  // 1. 通过 campaignId 查找关联策略
  if (campaignId) {
    const campaign = await prisma.inviteCampaign.findUnique({
      where: { campaignId },
      select: {
        budgetPolicyId: true,
        budgetPolicy: {
          select: {
            dailyTaskQuota: true,
            dailyRealLlmCallQuota: true,
            connectorCallQuota: true,
            llmNodeWhitelist: true,
          },
        },
      },
    })

    if (campaign?.budgetPolicy) {
      return normalizePolicy(campaign.budgetPolicy)
    }
  }

  // 2. 回退到 workspace 默认策略
  const defaultPolicy = await prisma.budgetPolicy.findFirst({
    where: { workspaceId, isDefault: true },
    select: {
      dailyTaskQuota: true,
      dailyRealLlmCallQuota: true,
      connectorCallQuota: true,
      llmNodeWhitelist: true,
    },
  })

  if (defaultPolicy) {
    return normalizePolicy(defaultPolicy)
  }

  // 3. 无策略
  return null
}

/**
 * 将 Prisma BudgetPolicy 记录归一化为 hermes-kernel 的 BudgetPolicy 接口。
 * llmNodeWhitelist 在 DB 中为 JSON 字符串，需解析为 string[]。
 */
function normalizePolicy(raw: {
  dailyTaskQuota: number
  dailyRealLlmCallQuota: number
  connectorCallQuota: number
  llmNodeWhitelist: string
}): BudgetPolicy {
  let whitelist: string[] = []
  try {
    const parsed: unknown = JSON.parse(raw.llmNodeWhitelist || "[]")
    if (Array.isArray(parsed)) {
      whitelist = parsed.filter((s): s is string => typeof s === "string")
    }
  } catch {
    // 解析失败回退空数组，与 parseToolScopes 同策略
  }

  return {
    dailyTaskQuota: raw.dailyTaskQuota,
    dailyRealLlmCallQuota: raw.dailyRealLlmCallQuota,
    connectorCallQuota: raw.connectorCallQuota,
    llmNodeWhitelist: whitelist,
  }
}

/**
 * 查询当日 usage 快照。
 *
 * 基于 AuditLog 统计当日已执行的动作次数：
 *   - taskCount: action = "task.dispatch"
 *   - realLlmCallCount: action = "model.route"
 *   - connectorCallCount: action = "connector.execute"
 *
 * 使用 [workspaceId, action, createdAt] 索引保证查询性能。
 */
async function fetchDailyUsage(workspaceId: string): Promise<BudgetUsageSnapshot> {
  const now = new Date()
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate())

  const [taskCount, realLlmCallCount, connectorCallCount] = await Promise.all([
    prisma.auditLog.count({
      where: {
        workspaceId,
        action: AuditAction.TASK_DISPATCH,
        createdAt: { gte: startOfDay },
      },
    }),
    prisma.auditLog.count({
      where: {
        workspaceId,
        action: AuditAction.MODEL_ROUTE,
        createdAt: { gte: startOfDay },
      },
    }),
    prisma.auditLog.count({
      where: {
        workspaceId,
        action: AuditAction.CONNECTOR_EXECUTE,
        createdAt: { gte: startOfDay },
      },
    }),
  ])

  return { taskCount, realLlmCallCount, connectorCallCount }
}

// ---- 主函数 ----

/**
 * 预算守卫：在执行路径前置检查 BudgetPolicy。
 *
 * 流程：
 *   1. 解析关联的 BudgetPolicy（campaign → default → null）
 *   2. 查询当日 usage 快照
 *   3. 调用 checkBudget 纯函数
 *   4. 写审计日志（budget.check.passed / budget.exhausted / budget.check.degraded）
 *   5. 返回决策结果
 *
 * 注意：
 *   - 无策略时不阻断（checkBudget 对 null 返回 allowed=true）
 *   - 审计写入失败不阻断主流程（与 writeAuditLog 设计一致）
 *   - 调用方根据返回的 allowed/degraded 决定是否继续执行或降级
 */
export async function budgetGuard(
  ctx: BudgetGuardContext,
): Promise<BudgetGuardResult> {
  const { workspaceId, campaignId, kind, nodeType, workflowRunId } = ctx
  const actor = ctx.actor ?? "system"

  try {
    // 1. 解析 BudgetPolicy
    const policy = await resolveBudgetPolicy(workspaceId, campaignId)

    // 2. 查询当日 usage 快照
    const usage = await fetchDailyUsage(workspaceId)

    // 3. 调用纯函数判定
    const decision = checkBudget(policy, usage, kind, nodeType)

    // 4. 写审计日志
    const auditAction = decision.allowed
      ? AuditAction.BUDGET_CHECK_PASSED
      : decision.reason === "node_not_whitelisted"
        ? AuditAction.BUDGET_CHECK_DEGRADED
        : AuditAction.BUDGET_EXHAUSTED

    const auditDetail = `budgetGuard: kind=${kind}, reason=${decision.reason}, ` +
      `usage=${decision.currentUsage}/${decision.quota}` +
      (nodeType ? `, nodeType=${nodeType}` : "") +
      (campaignId ? `, campaignId=${campaignId}` : "")

    await writeAuditLog({
      actor,
      action: auditAction,
      targetType: "BudgetPolicy",
      targetId: campaignId ?? workspaceId,
      detail: auditDetail,
      riskLevel: decision.allowed ? "low" : "high",
      workspaceId,
      workflowRunId,
      contextSnapshot: {
        kind,
        reason: decision.reason,
        allowed: decision.allowed,
        degraded: decision.degraded,
        currentUsage: decision.currentUsage,
        quota: decision.quota,
        nodeType: nodeType ?? null,
        campaignId: campaignId ?? null,
        hasPolicy: policy !== null,
      },
    })

    // 5. 返回决策结果
    return {
      allowed: decision.allowed,
      degraded: decision.degraded,
      reason: decision.reason,
      decision,
    }
  } catch (error) {
    // 预算检查自身异常不阻断主流程（fail-open），但记录错误日志
    // 与 AGENTS.md §9.4 降级路径约定一致：配置问题不阻断业务
    logger.error(
      `[budgetGuard] 预算检查过程异常，fail-open 放行（须排查）`,
      {
        workspaceId,
        kind,
        campaignId: campaignId ?? null,
        error: error instanceof Error ? error.message : String(error),
      },
    )

    return {
      allowed: true,
      degraded: false,
      reason: "check_error_fail_open",
    }
  }
}
