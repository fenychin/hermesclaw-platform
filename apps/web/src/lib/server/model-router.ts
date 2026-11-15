/**
 * 策略路由模块（Model Router）
 *
 * —— Harness「策略路由」环境层：依据任务类型 / 风险等级 / 预算上下文，
 *    决定单次 LLM 调用应使用的 Provider 与模型，并将决策留痕至审计日志。
 *
 * 设计要点（遵循 AGENTS.md）：
 *   - §1.2 环境驱动：调用方不得自行硬编码模型，统一经 selectModel() 决策；
 *   - §1.2 数据主权：每次路由决策必须写入 AuditLog（无日志的静默执行属违规）；
 *   - §2.3 失败自动降级：选中 Provider 的 API Key 缺失时，自动降级到可用 Provider；
 *   - 复用 llm-provider.ts 的 Provider 概念，不重复实现底层调用模板。
 *
 * ⚠️ 仅在服务端调用（读取环境变量 + 数据库）。
 */
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import {
  actorFromSession,
  createAuditEntry,
  updateAuditEntry,
} from "@/lib/server/audit"
import type { AuditRiskLevel } from "@/types"
import { parseJsonField } from "@/lib/api-utils"
import { withTraceStep } from "./reasoning-trace"
import type { ReasoningTrace } from "@orrix/agent-os/event-contracts"
import {
  type LlmProvider,
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_DEEPSEEK_MODEL,
  DEFAULT_MINIMAX_MODEL,
  DEFAULT_ZAI_MODEL,
  ZAI_STANDARD_MODEL,
  DEFAULT_MOONSHOT_MODEL,
  isProviderAvailable,
} from "@/lib/server/llm-provider"

/** PPT/HTML 交付任务固定路由模型：GLM-5.3 标准版（zai，2026-11-03 回滚决策）。
 *  deepseek 输出硬上限 8192 对单文件演示文稿必然截断；GLM 可吃满 32768 交付预算。
 *  2026-11-03 真实验证：glm-5.3-flash 两轮各 10 页 deck 均失败
 *  （Style A 截断触发救捞 / Style B 输出被判定为 report 而非 ppt deck），
 *  flash 一次性成稿能力不足，回滚到标准版 glm-5.3。
 *  标准版验证（2026-11-03 第二轮）：该模型始终思考（disabled 会 400），reasoning 计入
 *  max_tokens 且 effort=low 仍占约 2/3 预算 → llm-provider 已对 zai+glm-5.3 传
 *  thinking effort=low，zai 钳制上限与交付预算同步提到 32768。 */
export const DELIVERABLE_GLM_MODEL = ZAI_STANDARD_MODEL

/**
 * 交付型意图（PPT/HTML 演示文稿等单文件交付物）自动路由到 GLM（2026-11-03 用户决策）。
 * 仅在 zai 已配置 API Key 时覆盖；否则保留原路由（由下游输出预算纪律 + 截断救捞兜底）。
 * 纯函数，便于单测。
 */
export function withDeliverableGlmRoute<T extends { provider: LlmProvider; model: string; reason: string }>(
  route: T,
  deliverableIntent: boolean,
): T {
  if (!deliverableIntent || !isProviderAvailable("zai")) return route
  if (route.provider === "zai" && route.model === DELIVERABLE_GLM_MODEL) return route
  return {
    ...route,
    provider: "zai",
    model: DELIVERABLE_GLM_MODEL,
    reason: `${route.reason} + 交付任务自动路由 GLM（输出预算 32768，规避 deepseek 8192 截断）`,
  }
}

// ==============================
// 类型定义
// ==============================

/** 任务类型 */
export type TaskType = "chat" | "workflow" | "analysis" | "generation"

/** 路由风险等级（注意：与 AuditLog 的 low|mid|high 不同，此处用 medium） */
export type RouteRiskLevel = "low" | "medium" | "high"

/** 策略路由上下文 */
export interface ModelRouteContext {
  /** 任务类型 */
  taskType: TaskType
  /** 风险等级 */
  riskLevel: RouteRiskLevel
  /** 预估 token 数（供后续预算 / 限流策略扩展） */
  estimatedTokens: number
  /** 工作空间 ID（多租户隔离 + 配置读取 + 审计归属） */
  workspaceId: string
  /** 关联的工作流运行 ID */
  workflowRunId?: string
}

/** 路由决策结果 */
export interface RoutingDecision {
  /** 选中的 Provider */
  provider: LlmProvider
  /** 选中的模型 ID */
  model: string
  /** 决策理由（人类可读，写入审计 detail） */
  reason: string
}

// ==============================
// 常量（复用 llm-provider.ts 共享常量，杜绝两套漂移）
// ==============================

/** 高风险任务使用的高能力模型 */
const HIGH_CAPABILITY_MODEL = DEFAULT_ANTHROPIC_MODEL
// 工作流等成本敏感任务使用的成本优化模型
// 2026-10-29（用户指示）：Z.AI 额度不稳（429 余额不足频发），成本优化档切换至 DeepSeek
// （deepseek-flash 多模态，与兜底同源同额度池）；Z.AI 恢复稳定后如需切回改回 DEFAULT_ZAI_MODEL
const COST_OPTIMIZED_MODEL = DEFAULT_DEEPSEEK_MODEL
/** 兜底默认模型（对话最佳组合：deepseek-flash 多模态） */
const FALLBACK_MODEL = DEFAULT_DEEPSEEK_MODEL
/** 系统中允许参与评估及决策调度的 Provider 降级链（按顺序降级；MiniMax 用户首选） */
const ALL_PROVIDERS: LlmProvider[] = ["minimax", "anthropic", "deepseek", "zai", "moonshot"]

// ==============================
// 工作空间模型配置
// ==============================

/** 各 taskType 的 Provider 偏好映射 */
type TaskProviderMap = Partial<Record<TaskType, LlmProvider>>

/** 工作空间模型路由配置（settings UI 可配置项） */
export interface WorkspaceModelSettings {
  /** 默认模型（路由 fallback） */
  defaultModel: string
  /** 各 taskType 的 Provider 偏好 */
  taskProviderMap: TaskProviderMap
}

/** 配置缺省值（无记录时返回；2026-08-27 最佳国内组合） */
const DEFAULT_MODEL_SETTINGS: WorkspaceModelSettings = {
  defaultModel: FALLBACK_MODEL,
  // chat→deepseek-flash、analysis→kimi-k3、generation→MiniMax-M3；
  // workflow 由硬编码分支路由至 GLM-5.3-Flash（见 selectModel）
  taskProviderMap: { chat: "deepseek", analysis: "moonshot", generation: "minimax" },
}

/**
 * 读取某个工作空间的模型路由配置；无记录时返回缺省值。
 * 配置读取失败不应阻断路由，降级为缺省值并告警。
 */
export async function getWorkspaceModelSettings(
  workspaceId: string,
): Promise<WorkspaceModelSettings> {
  try {
    const row = await prisma.workspaceSettings.findUnique({
      where: { workspaceId },
    })
    if (!row) return DEFAULT_MODEL_SETTINGS
    return {
      defaultModel: row.defaultModel || FALLBACK_MODEL,
      taskProviderMap: parseJsonField<TaskProviderMap>(row.taskProviderMap, {}),
    }
  } catch (error) {
    logger.warn("[model-router] 读取 WorkspaceSettings 失败，使用缺省配置", {
      workspaceId,
      error: error instanceof Error ? error.message : "未知错误",
    })
    return DEFAULT_MODEL_SETTINGS
  }
}

// ==============================
// 辅助函数
// ==============================

/** 由模型 ID 推断 Provider */
function providerOf(model: string): LlmProvider {
  const m = model.toLowerCase()
  if (m.startsWith("claude")) return "anthropic"
  if (m.startsWith("abab") || m.includes("minimax")) return "minimax"
  if (m.startsWith("glm")) return "zai"
  if (m.startsWith("kimi")) return "moonshot"
  return "deepseek"
}

// isProviderAvailable() 从 llm-provider.ts 共享导入，此处不重复实现。

/** 将路由风险等级映射为审计风险等级（现两者均使用 'medium'，仅作类型收窄） */
function toAuditRiskLevel(level: RouteRiskLevel): AuditRiskLevel {
  return level as AuditRiskLevel
}

/**
 * Provider 可用性降级：选中 Provider 不可用时，遍历降级链切换到另一可用 Provider。
 * 返回最终 provider/model 及是否发生降级（用于审计留痕）。
 */
function reconcileAvailability(
  provider: LlmProvider,
  model: string,
): { provider: LlmProvider; model: string; degraded: boolean } {
  if (isProviderAvailable(provider)) {
    return { provider, model, degraded: false }
  }

  // 遍历降级链中除当前 provider 外第一个可用的 Provider
  for (const p of ALL_PROVIDERS) {
    if (p !== provider && isProviderAvailable(p)) {
      // 降级时必须使用目标 Provider 的默认模型，不能用原 Provider 的模型
      // 否则会出现"降级到 deepseek 但 model 仍是 MiniMax-M3"导致 API 400
      const fallbackModel =
        p === "anthropic" ? HIGH_CAPABILITY_MODEL
        : p === "minimax" ? DEFAULT_MINIMAX_MODEL
        : p === "zai" ? DEFAULT_ZAI_MODEL
        : p === "moonshot" ? DEFAULT_MOONSHOT_MODEL
        : DEFAULT_DEEPSEEK_MODEL
      return { provider: p, model: fallbackModel, degraded: true }
    }
  }

  // 均不可用：保持原决策，由调用方在实际请求时报错处理
  return { provider, model, degraded: false }
}

// ==============================
// 核心路由
// ==============================

/**
 * 依据上下文选择 Provider 与模型，并写入审计日志。
 *
 * 优先级：
 *   1. riskLevel === 'high'                    → 高能力模型（claude-sonnet-4-6 / anthropic）
 *   2. taskType === 'workflow' 且非 high       → 成本优化模型（glm-5.3-flash / zai，2026-08-27 起）
 *   3. 其余                                     → 默认模型（WorkspaceSettings 可配置，fallback deepseek-flash）
 *
 * 决策后执行 Provider 可用性降级（§2.3），并将最终决策写入 AuditLog（§1.2）。
 */
export async function selectModel(
  ctx: ModelRouteContext,
  trace?: ReasoningTrace
): Promise<RoutingDecision> {
  return withTraceStep(
    trace,
    {
      type: 'model.route',
      label: '选择推理模型',
      inputs: {
        taskType: ctx.taskType,
        riskLevel: ctx.riskLevel,
        estimatedTokens: ctx.estimatedTokens,
      },
    },
    async (step) => {
      let provider: LlmProvider
      let model: string
      let reason: string

      if (ctx.riskLevel === "high") {
        // 1. 高风险 → 高能力模型
        provider = "anthropic"
        model = HIGH_CAPABILITY_MODEL
        reason = "高风险任务路由至高能力模型"
      } else if (ctx.taskType === "workflow") {
        // 2. 工作流（非高风险）→ 成本优化模型（2026-10-29 起：DeepSeek deepseek-flash，与兜底同额度池）
        provider = "deepseek"
        model = COST_OPTIMIZED_MODEL
        reason = "工作流任务路由至成本优化模型"
      } else {
        // 3. 其余 → 工作空间默认模型 + taskType Provider 偏好
        const settings = await getWorkspaceModelSettings(ctx.workspaceId)
        model = settings.defaultModel || FALLBACK_MODEL
        // Provider 优先取 taskType 偏好，否则由默认模型推断
        provider = settings.taskProviderMap[ctx.taskType] ?? providerOf(model)
        // 偏好 Provider 与模型不一致时，切换为该 Provider 的默认模型，保持语义连贯
        if (provider !== providerOf(model)) {
          model =
            provider === "anthropic" ? HIGH_CAPABILITY_MODEL
            : provider === "minimax" ? DEFAULT_MINIMAX_MODEL
            : provider === "zai" ? DEFAULT_ZAI_MODEL
            : provider === "moonshot" ? DEFAULT_MOONSHOT_MODEL
            : DEFAULT_DEEPSEEK_MODEL
        }
        reason = "默认策略路由（工作空间配置）"
      }

      // Provider 可用性降级
      const resolved = reconcileAvailability(provider, model)
      const detail = resolved.degraded
        ? `${reason}；${provider} 不可用，已降级至 ${resolved.provider}/${resolved.model}`
        : `${reason}；taskType=${ctx.taskType}, est=${ctx.estimatedTokens} tokens`

      const decision: RoutingDecision = {
        provider: resolved.provider,
        model: resolved.model,
        reason: detail,
      }

      // §1.2 数据主权：路由决策必须留痕（无日志的静默执行属违规）
      // —— 附带 contextSnapshot 供 §4.4 Level 2 评估使用
      // —— automationLevel 根据 riskLevel 推断：high→L3, medium→L2, low→L1
      // —— triggeredBy 根据调用来源推断（chat/agent 触发 → user，workflow 触发 → system）
      // —— 使用统一预记录模式（createAuditEntry + updateAuditEntry），与其他高风险动作审计路径一致
      const automationLevel: "L1" | "L2" | "L3" | "L4" =
        ctx.riskLevel === "high" ? "L3" : ctx.riskLevel === "medium" ? "L2" : "L1"
      const triggeredBy: "user" | "system" | "cron" =
        ctx.taskType === "workflow" ? "system" : "user"

      const auditEntry = await createAuditEntry({
        actor: await actorFromSession(),
        action: "model.route",
        targetType: "model",
        targetId: decision.model,
        detail: decision.reason,
        riskLevel: toAuditRiskLevel(ctx.riskLevel),
        workspaceId: ctx.workspaceId,
        workflowRunId: ctx.workflowRunId,
        contextSnapshot: {
          taskType: ctx.taskType,
          estimatedTokens: ctx.estimatedTokens,
          selectedProvider: resolved.provider,
          selectedModel: resolved.model,
          degraded: resolved.degraded,
          originalProvider: provider,
          originalModel: model,
        },
        automationLevel,
        triggeredBy,
      })

      if (auditEntry.ok) {
        await updateAuditEntry({
          auditId: auditEntry.auditId,
          status: "success",
          detail: decision.reason,
        })
      }
      // 审计失败不阻断路由决策（createAuditEntry 内部已 console.error）

      step._pendingUpdate = {
        outputs: {
          selectedModel: decision.model,
          provider: decision.provider,
          routingReason: decision.reason,
        },
      }

      return decision
    }
  )
}

