/**
 * Research Budget Generator — 研究预算生成器
 *
 * SEARCH-V3-#C5：Hermes 决策、OpenClaw 执行的预算边界对象。
 *
 * 三域原则第一域：Hermes Control Kernel。
 * 根据 SearchIntent + frontendPrimary + depth 生成 ResearchBudget，
 * 不执行任何外部 IO。
 *
 * 预算表（C5 要求，token 消耗降低 ≥40% 的核心机制）：
 * | 场景             | maxRounds | decisionTokens | synthesisTokens | totalLlmTokens |
 * |------------------|-----------|----------------|-----------------|----------------|
 * | 普通搜索         | 0-1       | 0-600          | 800-1200        | 1,500          |
 * | 简单深度研究     | 2         | 800-1000       | 1,600-2,000     | 4,000          |
 * | 标准深度研究     | 3         | 1,000-1,200    | 2,000-2,500     | 6,000          |
 * | 高复杂研究       | 4         | 1,200-1,500    | 2,500-3,000     | 8,000          |
 *
 * 旧实现固定 5 轮 × 2000 + 4000 = 最坏 14000 token；
 * 新预算表 standard 档上限 6000 token，降低 ≥57%。
 */

import type { ResearchBudget } from "../../event-contracts"
import type { SearchFrontendPrimary } from "../../event-contracts"
import type { SearchIntent, SearchIntentType } from "./search-intent-router"

/** 预算档位（与 C5 表对应）。 */
export type BudgetTier = "normal-search" | "simple-research" | "standard-research" | "deep-research"

export interface ResearchBudgetInput {
  /** 搜索意图类型 */
  intentType: SearchIntentType
  /** 前端一级 mode */
  frontendPrimary: SearchFrontendPrimary
  /** 搜索深度 */
  depth?: "quick" | "standard" | "deep"
}

/**
 * 根据输入判定预算档位。
 *
 * 规则：
 * - direct_url_fetch → normal-search（单 URL 抓取，无需多轮）
 * - frontendPrimary=search → normal-search
 * - frontendPrimary=deep_research + depth=quick → simple-research
 * - frontendPrimary=deep_research + depth=standard（或缺省）→ standard-research
 * - frontendPrimary=deep_research + depth=deep → deep-research
 * - frontendPrimary=model_committee → deep-research（premium 通道）
 * - frontendPrimary=step_by_step → normal-search
 */
export function resolveBudgetTier(input: ResearchBudgetInput): BudgetTier {
  const { intentType, frontendPrimary, depth } = input

  // direct_url_fetch 始终是普通搜索（单 URL 抓取）
  if (intentType === "direct_url_fetch") {
    return "normal-search"
  }

  // 非 deep_research / model_committee 的都是普通搜索
  if (frontendPrimary === "search" || frontendPrimary === "step_by_step") {
    return "normal-search"
  }

  // deep_research / model_committee 按深度分档
  if (depth === "deep" || frontendPrimary === "model_committee") {
    return "deep-research"
  }
  if (depth === "quick") {
    return "simple-research"
  }
  // 缺省深度 → standard
  return "standard-research"
}

/** 各档位预算预设（C5 表的代码化）。 */
const BUDGET_PRESETS: Record<BudgetTier, Omit<ResearchBudget, "deadlineMs" | "cacheMode">> = {
  "normal-search": {
    maxRounds: 0,
    maxQueriesPerRound: 3,
    maxResultsPerQuery: 5,
    maxSnippetChars: 800,
    maxDecisionTokens: 600,
    maxSynthesisTokens: 1000,
    maxTotalLlmTokens: 1500,
    maxConnectorCalls: 3,
  },
  "simple-research": {
    maxRounds: 2,
    maxQueriesPerRound: 3,
    maxResultsPerQuery: 5,
    maxSnippetChars: 1000,
    maxDecisionTokens: 1000,
    maxSynthesisTokens: 2000,
    maxTotalLlmTokens: 4000,
    maxConnectorCalls: 6,
  },
  "standard-research": {
    maxRounds: 3,
    maxQueriesPerRound: 3,
    maxResultsPerQuery: 5,
    maxSnippetChars: 1200,
    maxDecisionTokens: 1200,
    maxSynthesisTokens: 2500,
    maxTotalLlmTokens: 6000,
    maxConnectorCalls: 9,
  },
  "deep-research": {
    maxRounds: 4,
    maxQueriesPerRound: 4,
    maxResultsPerQuery: 8,
    maxSnippetChars: 1500,
    maxDecisionTokens: 1500,
    maxSynthesisTokens: 3000,
    maxTotalLlmTokens: 8000,
    maxConnectorCalls: 12,
  },
}

export interface CreateResearchBudgetOptions {
  /** 覆盖默认档位判定（调用方已显式指定档位时使用，如引擎透传 options.budgetTier） */
  tier?: BudgetTier
  /** 覆盖默认 deadlineMs（毫秒） */
  deadlineMs?: number
  /** 覆盖默认 cacheMode */
  cacheMode?: ResearchBudget["cacheMode"]
}

/**
 * 生成 ResearchBudget。
 *
 * 默认值：
 * - deadlineMs: normal-search=15s, simple=30s, standard=60s, deep=90s
 * - cacheMode: "prefer-cache"（除非调用方覆盖）
 */
export function createResearchBudget(
  input: ResearchBudgetInput,
  options: CreateResearchBudgetOptions = {},
): ResearchBudget {
  const tier = options.tier ?? resolveBudgetTier(input)
  const preset = BUDGET_PRESETS[tier]

  const defaultDeadlineMs: Record<BudgetTier, number> = {
    "normal-search": 15_000,
    "simple-research": 30_000,
    "standard-research": 60_000,
    "deep-research": 90_000,
  }

  return {
    ...preset,
    deadlineMs: options.deadlineMs ?? defaultDeadlineMs[tier],
    cacheMode: options.cacheMode ?? "prefer-cache",
  }
}

/**
 * 从 SearchIntent 生成预算（便捷封装）。
 */
export function createBudgetFromIntent(
  intent: SearchIntent,
  options?: CreateResearchBudgetOptions,
): ResearchBudget {
  return createResearchBudget(
    {
      intentType: intent.type,
      frontendPrimary: intent.frontendPrimary,
      depth: intent.depth,
    },
    options,
  )
}

/**
 * 预算消耗追踪器（SEARCH-V3-#C5）。
 * Deep Research 引擎每轮调用 track() 累计 token 与 connector 调用，
 * 超预算时 shouldStop() 返回 true。
 */
export class BudgetTracker {
  private usedDecisionTokens = 0
  private usedSynthesisTokens = 0
  private connectorCalls = 0
  private cacheHits = 0
  private readonly budget: ResearchBudget

  constructor(budget: ResearchBudget) {
    this.budget = budget
  }

  /** 记录一轮 LLM 决策 token 消耗。 */
  trackDecision(tokens: number): void {
    this.usedDecisionTokens += Math.max(0, Math.floor(tokens))
  }

  /** 记录 synthesis token 消耗。 */
  trackSynthesis(tokens: number): void {
    this.usedSynthesisTokens += Math.max(0, Math.floor(tokens))
  }

  /** 记录一次连接器调用。 */
  trackConnectorCall(cacheHit = false): void {
    this.connectorCalls += 1
    if (cacheHit) this.cacheHits += 1
  }

  /** 已用 LLM token 总量。 */
  get totalLlmTokensUsed(): number {
    return this.usedDecisionTokens + this.usedSynthesisTokens
  }

  /** 是否已超预算（应停止）。 */
  shouldStop(round: number): boolean {
    if (round > this.budget.maxRounds) return true
    if (this.totalLlmTokensUsed >= this.budget.maxTotalLlmTokens) return true
    if (this.connectorCalls >= this.budget.maxConnectorCalls) return true
    if (Date.now() - this.startTime >= this.budget.deadlineMs) return true
    return false
  }

  /** 预算消耗快照（写入 summary.budget）。 */
  toSnapshot() {
    return {
      plannedTokens: this.budget.maxTotalLlmTokens,
      actualTokens: this.totalLlmTokensUsed,
      connectorCalls: this.connectorCalls,
      cacheHits: this.cacheHits,
    }
  }

  private startTime = Date.now()

  /** 重新锚定 deadline 起点：轮前数据采集阶段（初始搜索/社交/一手源/新闻）不应预支迭代期 deadline。 */
  restartDeadline(): void {
    this.startTime = Date.now()
  }
}
