/**
 * Search Cost Tracker 单元测试
 *
 * Phase 2.5.3: 验证搜索成本核算服务的正确性
 * - Tavily API credit 成本计算
 * - LLM token 成本计算（按 provider/model 分别计价）
 * - 成本汇总和详情查询
 * - 统计重置
 */

import { describe, it, expect, beforeEach, vi } from "vitest"
import { getTavilyUsageStats, clearTavilyCache } from "@hermesclaw/openclaw-adapter"
import { getLlmUsageStats, resetLlmUsageStats } from "../llm-provider"
import {
  getSearchCostSummary,
  getSearchCostDetails,
  resetSearchCostStats,
} from "../search-cost-tracker"

// Mock 依赖模块
vi.mock("@hermesclaw/openclaw-adapter", () => ({
  getTavilyUsageStats: vi.fn(() => ({
    totalApiCalls: 10,
    totalApiErrors: 1,
    totalCachedCalls: 5,
    errorRate: 0.09,
    totalApiCredits: 15, // 假设 15 credits
  })),
  clearTavilyCache: vi.fn(),
}))

vi.mock("../llm-provider", () => ({
  getLlmUsageStats: vi.fn(() => ({
    totalCalls: 20,
    totalInputTokens: 50000,
    totalOutputTokens: 10000,
    totalTokens: 60000,
    callsByProvider: {
      deepseek: 15,
      anthropic: 5,
    },
    callsByModel: {
      "deepseek-chat": 15,
      "claude-sonnet-4-6": 5,
    },
  })),
  resetLlmUsageStats: vi.fn(),
}))

describe("Search Cost Tracker", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe("getSearchCostSummary", () => {
    it("应正确计算 Tavily API 成本", () => {
      const summary = getSearchCostSummary()

      // Tavily: 15 credits * $0.003/credit = $0.045
      expect(summary.tavilyCredits).toBe(15)
      expect(summary.tavilyCost).toBeCloseTo(0.045, 3)
    })

    it("应正确计算 LLM 成本（DeepSeek + Anthropic 混合）", () => {
      const summary = getSearchCostSummary()

      // DeepSeek: 50000 * 0.75 * 0.14 + 10000 * 0.75 * 0.28 = 5250 + 2100 = 7350 / 1M = $0.00735
      // Anthropic: 50000 * 0.25 * 3.0 + 10000 * 0.25 * 15.0 = 37500 + 37500 = 75000 / 1M = $0.075
      // 总计约 $0.08235
      expect(summary.llmCost).toBeGreaterThan(0)
      expect(summary.llmTotalTokens).toBe(60000)
      expect(summary.llmInputTokens).toBe(50000)
      expect(summary.llmOutputTokens).toBe(10000)
    })

    it("应正确汇总总成本", () => {
      const summary = getSearchCostSummary()

      expect(summary.totalCost).toBeCloseTo(
        summary.tavilyCost + summary.llmCost,
        5,
      )
    })

    it("应返回完整的成本摘要结构", () => {
      const summary = getSearchCostSummary()

      expect(summary).toHaveProperty("tavilyCost")
      expect(summary).toHaveProperty("tavilyCredits")
      expect(summary).toHaveProperty("llmCost")
      expect(summary).toHaveProperty("llmTotalTokens")
      expect(summary).toHaveProperty("llmInputTokens")
      expect(summary).toHaveProperty("llmOutputTokens")
      expect(summary).toHaveProperty("totalCost")
    })
  })

  describe("getSearchCostDetails", () => {
    it("应返回详细的成本分解", () => {
      const details = getSearchCostDetails()

      expect(details.tavilyStats).toBeDefined()
      expect(details.llmStats).toBeDefined()
      expect(details.costByProvider).toBeDefined()
      expect(details.timestamp).toBeDefined()
    })

    it("应包含 Tavily 调用统计", () => {
      const details = getSearchCostDetails()

      expect(details.tavilyStats.totalCalls).toBe(10)
      expect(details.tavilyStats.totalErrors).toBe(1)
      expect(details.tavilyStats.cachedCalls).toBe(5)
      expect(details.tavilyStats.errorRate).toBeCloseTo(0.09, 2)
    })

    it("应包含 LLM 调用统计", () => {
      const details = getSearchCostDetails()

      expect(details.llmStats.totalCalls).toBe(20)
      expect(details.llmStats.callsByProvider).toEqual({
        deepseek: 15,
        anthropic: 5,
      })
      expect(details.llmStats.callsByModel).toEqual({
        "deepseek-chat": 15,
        "claude-sonnet-4-6": 5,
      })
    })

    it("应按 provider 拆分成本", () => {
      const details = getSearchCostDetails()

      expect(details.costByProvider).toHaveProperty("deepseek")
      expect(details.costByProvider).toHaveProperty("anthropic")
      expect(details.costByProvider.deepseek).toBeGreaterThan(0)
      expect(details.costByProvider.anthropic).toBeGreaterThan(0)
    })

    it("Anthropic 成本应高于 DeepSeek（单价差异）", () => {
      const details = getSearchCostDetails()

      // Anthropic 单价远高于 DeepSeek，即使调用次数少
      expect(details.costByProvider.anthropic).toBeGreaterThan(
        details.costByProvider.deepseek,
      )
    })
  })

  describe("resetSearchCostStats", () => {
    it("应调用 Tavily 和 LLM 统计重置函数", () => {
      resetSearchCostStats()

      expect(clearTavilyCache).toHaveBeenCalled()
      expect(resetLlmUsageStats).toHaveBeenCalled()
    })
  })

  describe("边界情况", () => {
    it("应处理 0 调用场景", async () => {
      vi.mocked(getTavilyUsageStats).mockReturnValueOnce({
        totalApiCalls: 0,
        totalApiErrors: 0,
        totalCachedCalls: 0,
        errorRate: 0,
        totalApiCredits: 0,
      })

      vi.mocked(getLlmUsageStats).mockReturnValueOnce({
        totalCalls: 0,
        totalInputTokens: 0,
        totalOutputTokens: 0,
        totalTokens: 0,
        callsByProvider: {},
        callsByModel: {},
      })

      const summary = getSearchCostSummary()

      expect(summary.tavilyCost).toBe(0)
      expect(summary.llmCost).toBe(0)
      expect(summary.totalCost).toBe(0)
    })

    it("应处理只有 Tavily 调用无 LLM 调用场景", async () => {
      vi.mocked(getTavilyUsageStats).mockReturnValueOnce({
        totalApiCalls: 5,
        totalApiErrors: 0,
        totalCachedCalls: 2,
        errorRate: 0,
        totalApiCredits: 5,
      })

      vi.mocked(getLlmUsageStats).mockReturnValueOnce({
        totalCalls: 0,
        totalInputTokens: 0,
        totalOutputTokens: 0,
        totalTokens: 0,
        callsByProvider: {},
        callsByModel: {},
      })

      const summary = getSearchCostSummary()

      expect(summary.tavilyCost).toBeCloseTo(0.015, 3) // 5 * 0.003
      expect(summary.llmCost).toBe(0)
      expect(summary.totalCost).toBeCloseTo(0.015, 3)
    })

    it("应处理只有 LLM 调用无 Tavily 调用场景", async () => {
      vi.mocked(getTavilyUsageStats).mockReturnValueOnce({
        totalApiCalls: 0,
        totalApiErrors: 0,
        totalCachedCalls: 0,
        errorRate: 0,
        totalApiCredits: 0,
      })

      vi.mocked(getLlmUsageStats).mockReturnValueOnce({
        totalCalls: 10,
        totalInputTokens: 20000,
        totalOutputTokens: 5000,
        totalTokens: 25000,
        callsByProvider: { deepseek: 10 },
        callsByModel: { "deepseek-chat": 10 },
      })

      const summary = getSearchCostSummary()

      expect(summary.tavilyCost).toBe(0)
      expect(summary.llmCost).toBeGreaterThan(0)
      expect(summary.totalCost).toBeGreaterThan(0)
    })

    it("应处理未知 provider（返回 0 成本）", async () => {
      vi.mocked(getLlmUsageStats).mockReturnValueOnce({
        totalCalls: 5,
        totalInputTokens: 10000,
        totalOutputTokens: 2000,
        totalTokens: 12000,
        callsByProvider: { unknown_provider: 5 },
        callsByModel: { "unknown-model": 5 },
      })

      const details = getSearchCostDetails()

      // 未知 provider 成本应为 0
      expect(details.costByProvider.unknown_provider).toBe(0)
    })
  })

  describe("定价准确性", () => {
    it("Tavily basic 模式应为 1 credit", () => {
      // 通过 getSearchCostDetails 间接验证
      // 15 credits 对应 10 次 API 调用（部分 advanced 模式 2 credits）
      const details = getSearchCostDetails()
      expect(details.tavilyCredits).toBe(15)
    })

    it("DeepSeek 定价应为 $0.14/M input + $0.28/M output", () => {
      // 验证 DeepSeek 单独的成本计算
      const details = getSearchCostDetails()
      const deepseekRatio = 15 / 20 // 75% 调用
      const deepseekInputTokens = 50000 * deepseekRatio
      const deepseekOutputTokens = 10000 * deepseekRatio
      const expectedCost =
        (deepseekInputTokens * 0.14 + deepseekOutputTokens * 0.28) / 1_000_000

      expect(details.costByProvider.deepseek).toBeCloseTo(expectedCost, 5)
    })

    it("Anthropic Claude Sonnet 定价应为 $3/M input + $15/M output", () => {
      const details = getSearchCostDetails()
      const anthropicRatio = 5 / 20 // 25% 调用
      const anthropicInputTokens = 50000 * anthropicRatio
      const anthropicOutputTokens = 10000 * anthropicRatio
      const expectedCost =
        (anthropicInputTokens * 3.0 + anthropicOutputTokens * 15.0) / 1_000_000

      expect(details.costByProvider.anthropic).toBeCloseTo(expectedCost, 5)
    })
  })
})
