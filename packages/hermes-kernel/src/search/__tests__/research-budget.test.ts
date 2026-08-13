/**
 * research-budget.ts 测试（SEARCH-V3-#C5）
 *
 * 覆盖：
 * - resolveBudgetTier 四档分档
 * - createResearchBudget 预算值与 C5 表一致
 * - BudgetTracker 超预算检测
 * - [长期红线] token 上限不超过 C5 表规定值
 */
import { describe, it, expect } from "vitest"
import {
  resolveBudgetTier,
  createResearchBudget,
  createBudgetFromIntent,
  BudgetTracker,
} from "../research-budget"
import type { SearchIntent } from "../search-intent-router"

describe("resolveBudgetTier（SEARCH-V3-#C5）", () => {
  it("direct_url_fetch → normal-search", () => {
    expect(resolveBudgetTier({ intentType: "direct_url_fetch", frontendPrimary: "search" }))
      .toBe("normal-search")
  })
  it("frontendPrimary=search → normal-search", () => {
    expect(resolveBudgetTier({ intentType: "company_discovery", frontendPrimary: "search" }))
      .toBe("normal-search")
  })
  it("frontendPrimary=step_by_step → normal-search", () => {
    expect(resolveBudgetTier({ intentType: "industry_research", frontendPrimary: "step_by_step" }))
      .toBe("normal-search")
  })
  it("deep_research + depth=quick → simple-research", () => {
    expect(resolveBudgetTier({ intentType: "industry_research", frontendPrimary: "deep_research", depth: "quick" }))
      .toBe("simple-research")
  })
  it("deep_research + depth=standard → standard-research", () => {
    expect(resolveBudgetTier({ intentType: "industry_research", frontendPrimary: "deep_research", depth: "standard" }))
      .toBe("standard-research")
  })
  it("deep_research + 缺省 depth → standard-research", () => {
    expect(resolveBudgetTier({ intentType: "industry_research", frontendPrimary: "deep_research" }))
      .toBe("standard-research")
  })
  it("deep_research + depth=deep → deep-research", () => {
    expect(resolveBudgetTier({ intentType: "industry_research", frontendPrimary: "deep_research", depth: "deep" }))
      .toBe("deep-research")
  })
  it("model_committee → deep-research（premium 通道）", () => {
    expect(resolveBudgetTier({ intentType: "company_discovery", frontendPrimary: "model_committee" }))
      .toBe("deep-research")
  })
})

describe("createResearchBudget 预算值 [长期红线]", () => {
  it("[长期红线] normal-search 总 token ≤ 1500", () => {
    const b = createResearchBudget({ intentType: "direct_url_fetch", frontendPrimary: "search" })
    expect(b.maxRounds).toBe(0)
    expect(b.maxTotalLlmTokens).toBeLessThanOrEqual(1500)
    expect(b.maxSynthesisTokens).toBeLessThanOrEqual(1200)
  })
  it("[长期红线] simple-research 总 token ≤ 4000, maxRounds=2", () => {
    const b = createResearchBudget({ intentType: "industry_research", frontendPrimary: "deep_research", depth: "quick" })
    expect(b.maxRounds).toBe(2)
    expect(b.maxTotalLlmTokens).toBeLessThanOrEqual(4000)
  })
  it("[长期红线] standard-research 总 token ≤ 6000, maxRounds=3", () => {
    const b = createResearchBudget({ intentType: "industry_research", frontendPrimary: "deep_research", depth: "standard" })
    expect(b.maxRounds).toBe(3)
    expect(b.maxTotalLlmTokens).toBeLessThanOrEqual(6000)
  })
  it("[长期红线] deep-research 总 token ≤ 8000, maxRounds=4", () => {
    const b = createResearchBudget({ intentType: "industry_research", frontendPrimary: "deep_research", depth: "deep" })
    expect(b.maxRounds).toBe(4)
    expect(b.maxTotalLlmTokens).toBeLessThanOrEqual(8000)
  })
  it("[长期红线] 所有档位 maxRounds ≤ 4（C5 硬上限）", () => {
    const tiers = [
      { intentType: "direct_url_fetch" as const, frontendPrimary: "search" as const },
      { intentType: "industry_research" as const, frontendPrimary: "deep_research" as const, depth: "quick" as const },
      { intentType: "industry_research" as const, frontendPrimary: "deep_research" as const, depth: "standard" as const },
      { intentType: "industry_research" as const, frontendPrimary: "deep_research" as const, depth: "deep" as const },
    ]
    for (const t of tiers) {
      const b = createResearchBudget(t)
      expect(b.maxRounds).toBeLessThanOrEqual(4)
    }
  })
  it("cacheMode 默认 prefer-cache", () => {
    const b = createResearchBudget({ intentType: "direct_url_fetch", frontendPrimary: "search" })
    expect(b.cacheMode).toBe("prefer-cache")
  })
  it("deadlineMs 按档位递增", () => {
    const normal = createResearchBudget({ intentType: "direct_url_fetch", frontendPrimary: "search" })
    const deep = createResearchBudget({ intentType: "industry_research", frontendPrimary: "deep_research", depth: "deep" })
    expect(deep.deadlineMs).toBeGreaterThan(normal.deadlineMs)
  })
  it("options 可覆盖 deadlineMs 与 cacheMode", () => {
    const b = createResearchBudget(
      { intentType: "direct_url_fetch", frontendPrimary: "search" },
      { deadlineMs: 99999, cacheMode: "network-only" },
    )
    expect(b.deadlineMs).toBe(99999)
    expect(b.cacheMode).toBe("network-only")
  })
})

describe("createBudgetFromIntent", () => {
  it("从 SearchIntent 生成预算", () => {
    const intent: SearchIntent = {
      type: "industry_research",
      frontendPrimary: "deep_research",
      query: "AI 行业趋势",
      entities: [],
      depth: "standard",
      confidence: 0.9,
    }
    const b = createBudgetFromIntent(intent)
    expect(b.maxRounds).toBe(3)
    expect(b.maxTotalLlmTokens).toBeLessThanOrEqual(6000)
  })
})

describe("BudgetTracker", () => {
  it("未超预算时 shouldStop=false", () => {
    const budget = createResearchBudget({ intentType: "industry_research", frontendPrimary: "deep_research", depth: "standard" })
    const tracker = new BudgetTracker(budget)
    tracker.trackDecision(500)
    tracker.trackConnectorCall()
    expect(tracker.shouldStop(1)).toBe(false)
  })
  it("超 maxRounds 时 shouldStop=true", () => {
    const budget = createResearchBudget({ intentType: "industry_research", frontendPrimary: "deep_research", depth: "standard" })
    const tracker = new BudgetTracker(budget)
    expect(tracker.shouldStop(4)).toBe(true) // maxRounds=3, round=4
  })
  it("超 maxTotalLlmTokens 时 shouldStop=true", () => {
    const budget = createResearchBudget({ intentType: "direct_url_fetch", frontendPrimary: "search" })
    const tracker = new BudgetTracker(budget)
    tracker.trackDecision(2000) // 超过 1500
    expect(tracker.shouldStop(0)).toBe(true)
  })
  it("超 maxConnectorCalls 时 shouldStop=true", () => {
    const budget = createResearchBudget({ intentType: "direct_url_fetch", frontendPrimary: "search" })
    const tracker = new BudgetTracker(budget)
    tracker.trackConnectorCall()
    tracker.trackConnectorCall()
    tracker.trackConnectorCall()
    tracker.trackConnectorCall() // 超过 3
    expect(tracker.shouldStop(0)).toBe(true)
  })
  it("toSnapshot 返回预算消耗快照", () => {
    const budget = createResearchBudget({ intentType: "industry_research", frontendPrimary: "deep_research", depth: "standard" })
    const tracker = new BudgetTracker(budget)
    tracker.trackDecision(800)
    tracker.trackSynthesis(1500)
    tracker.trackConnectorCall()
    tracker.trackConnectorCall(true) // cache hit
    const snap = tracker.toSnapshot()
    expect(snap.plannedTokens).toBe(budget.maxTotalLlmTokens)
    expect(snap.actualTokens).toBe(2300)
    expect(snap.connectorCalls).toBe(2)
    expect(snap.cacheHits).toBe(1)
  })
  it("[长期红线] standard-research 预算比旧固定 5×2000+4000=14000 降低 ≥40%", () => {
    const oldWorstCase = 5 * 2000 + 4000 // 14000
    const newBudget = createResearchBudget({ intentType: "industry_research", frontendPrimary: "deep_research", depth: "standard" })
    const reduction = (oldWorstCase - newBudget.maxTotalLlmTokens) / oldWorstCase
    expect(reduction).toBeGreaterThanOrEqual(0.4) // 降低 ≥40%
  })
})
