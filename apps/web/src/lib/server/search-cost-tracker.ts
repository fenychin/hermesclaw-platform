/**
 * Search Cost Tracker — 搜索成本核算服务
 *
 * Phase 2.5.3: 整合 Tavily API 和 LLM Token 的使用统计，提供统一的成本核算接口。
 *
 * 职责：
 * - 聚合 Tavily API credits 消耗
 * - 聚合 LLM token 使用统计
 * - 提供成本估算（基于公开定价）
 * - 供监控面板和告警系统调用
 */

import { getTavilyUsageStats, clearTavilyCache } from "@hermesclaw/openclaw-adapter"
import { getLlmUsageStats, resetLlmUsageStats } from "./llm-provider"

// ─── 定价配置（基于 2026-07 公开价格，可按需调整）─────────────────────

/** Tavily API 定价（每 credit 成本，单位：美元） */
const TAVILY_COST_PER_CREDIT = 0.003 // $0.003/credit (basic=1, advanced=2)

/** LLM 定价（每百万 token 成本，单位：美元） */
const LLM_PRICING = {
  deepseek: {
    input: 0.14, // $0.14/M tokens
    output: 0.28, // $0.28/M tokens
  },
  anthropic: {
    "claude-sonnet-4-6": {
      input: 3.0, // $3/M tokens
      output: 15.0, // $15/M tokens
    },
    default: {
      input: 3.0,
      output: 15.0,
    },
  },
} as const

// ─── 类型定义 ─────────────────────────────────────────────────────────

export interface CostBreakdown {
  /** Tavily API 成本（美元） */
  tavilyCost: number
  /** Tavily credits 消耗 */
  tavilyCredits: number
  /** LLM 成本（美元） */
  llmCost: number
  /** LLM 总 token 数 */
  llmTotalTokens: number
  /** LLM 输入 token 数 */
  llmInputTokens: number
  /** LLM 输出 token 数 */
  llmOutputTokens: number
  /** 总成本（美元） */
  totalCost: number
}

export interface CostDetails extends CostBreakdown {
  /** Tavily 调用统计 */
  tavilyStats: {
    totalCalls: number
    totalErrors: number
    cachedCalls: number
    errorRate: number
  }
  /** LLM 调用统计 */
  llmStats: {
    totalCalls: number
    callsByProvider: Record<string, number>
    callsByModel: Record<string, number>
  }
  /** 成本明细（按 provider 拆分） */
  costByProvider: Record<string, number>
  /** 统计时间戳 */
  timestamp: string
}

// ─── 成本计算 ─────────────────────────────────────────────────────────

/**
 * 计算 Tavily API 成本
 */
function calculateTavilyCost(credits: number): number {
  return credits * TAVILY_COST_PER_CREDIT
}

/**
 * 计算 LLM 成本（按 provider 和 model 分别计算）
 */
function calculateLlmCost(
  provider: string,
  model: string,
  inputTokens: number,
  outputTokens: number,
): number {
  if (provider === "deepseek") {
    const pricing = LLM_PRICING.deepseek
    return (inputTokens * pricing.input + outputTokens * pricing.output) / 1_000_000
  }

  if (provider === "anthropic") {
    const modelPricing =
      LLM_PRICING.anthropic[model as keyof typeof LLM_PRICING.anthropic] ??
      LLM_PRICING.anthropic.default
    return (inputTokens * modelPricing.input + outputTokens * modelPricing.output) / 1_000_000
  }

  // 未知 provider 返回 0（占位）
  return 0
}

// ─── 主接口 ───────────────────────────────────────────────────────────

/**
 * 获取搜索成本汇总（简化版）
 */
export function getSearchCostSummary(): CostBreakdown {
  const tavilyStats = getTavilyUsageStats()
  const llmStats = getLlmUsageStats()

  const tavilyCost = calculateTavilyCost(tavilyStats.totalApiCredits)
  const llmCost = calculateLlmCost(
    "deepseek", // 简化：假设主要是 deepseek
    "deepseek-chat",
    llmStats.totalInputTokens,
    llmStats.totalOutputTokens,
  )

  return {
    tavilyCost,
    tavilyCredits: tavilyStats.totalApiCredits,
    llmCost,
    llmTotalTokens: llmStats.totalTokens,
    llmInputTokens: llmStats.totalInputTokens,
    llmOutputTokens: llmStats.totalOutputTokens,
    totalCost: tavilyCost + llmCost,
  }
}

/**
 * 获取搜索成本详情（完整版，含分 provider 统计）
 */
export function getSearchCostDetails(): CostDetails {
  const tavilyStats = getTavilyUsageStats()
  const llmStats = getLlmUsageStats()

  // 计算 Tavily 成本
  const tavilyCost = calculateTavilyCost(tavilyStats.totalApiCredits)

  // 计算 LLM 成本（按 provider 拆分）
  let llmCost = 0
  const costByProvider: Record<string, number> = {}

  // 简化处理：按 provider 的总 token 比例分配
  // TODO: 未来可细化到每次调用记录
  for (const [provider, callCount] of Object.entries(llmStats.callsByProvider)) {
    if (callCount === 0) continue

    // 估算该 provider 的 token 使用（按调用次数比例）
    const providerRatio = callCount / llmStats.totalCalls
    const providerInputTokens = llmStats.totalInputTokens * providerRatio
    const providerOutputTokens = llmStats.totalOutputTokens * providerRatio

    const providerCost = calculateLlmCost(
      provider,
      provider === "deepseek" ? "deepseek-chat" : "claude-sonnet-4-6",
      providerInputTokens,
      providerOutputTokens,
    )

    costByProvider[provider] = providerCost
    llmCost += providerCost
  }

  return {
    tavilyCost,
    tavilyCredits: tavilyStats.totalApiCredits,
    llmCost,
    llmTotalTokens: llmStats.totalTokens,
    llmInputTokens: llmStats.totalInputTokens,
    llmOutputTokens: llmStats.totalOutputTokens,
    totalCost: tavilyCost + llmCost,
    tavilyStats: {
      totalCalls: tavilyStats.totalApiCalls,
      totalErrors: tavilyStats.totalApiErrors,
      cachedCalls: tavilyStats.totalCachedCalls,
      errorRate: tavilyStats.errorRate,
    },
    llmStats: {
      totalCalls: llmStats.totalCalls,
      callsByProvider: llmStats.callsByProvider,
      callsByModel: llmStats.callsByModel,
    },
    costByProvider,
    timestamp: new Date().toISOString(),
  }
}

/**
 * 重置所有统计（仅用于测试）
 */
export function resetSearchCostStats(): void {
  // Tavily 统计重置
  clearTavilyCache()

  // LLM 统计重置
  resetLlmUsageStats()
}
