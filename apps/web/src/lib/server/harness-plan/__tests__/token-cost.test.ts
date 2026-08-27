import { describe, it, expect } from "vitest"
import { computeTokenCost, TOKEN_PRICE_TABLE, USD_TO_CNY_RATE } from "../token-cost"

describe("token-cost（N5-1）", () => {
  it("token 级计费：deepseek-chat 44 输入 + 323 输出（人民币口径折算 USD）", () => {
    const r = computeTokenCost("deepseek", "deepseek-chat", { promptTokens: 44, completionTokens: 323 })
    expect(r.estimated).toBe(false)
    // 表内为元/M：44/1e6*2 + 323/1e6*8 = 0.002672 元；/7.1 ≈ 0.000376 USD
    expect(r.costUsd).toBeCloseTo(0.000376, 6)
  })

  it("usage 缺失 → estimated=true 兜底（不伪造）", () => {
    const r = computeTokenCost("deepseek", "deepseek-chat", null)
    expect(r.estimated).toBe(true)
    expect(r.costUsd).toBe(0)
  })

  it("provider/model 不在单价表 → estimated=true", () => {
    const r = computeTokenCost("unknown", "unknown-model", { promptTokens: 100, completionTokens: 100 })
    expect(r.estimated).toBe(true)
  })

  it("单价表含 6 个 2026-08-27 新版国内模型", () => {
    expect(TOKEN_PRICE_TABLE.deepseek?.["DeepSeek-V4-Flash-Vision-Exp"]).toBeDefined()
    expect(TOKEN_PRICE_TABLE.deepseek?.["DeepSeek-V4-Pro-0813"]).toBeDefined()
    expect(TOKEN_PRICE_TABLE.zai?.["glm-5.3"]).toBeDefined()
    expect(TOKEN_PRICE_TABLE.zai?.["glm-5.3-flash"]).toBeDefined()
    expect(TOKEN_PRICE_TABLE.moonshot?.["kimi-K3"]).toBeDefined()
    expect(TOKEN_PRICE_TABLE.minimax?.["MiniMax-M3"]).toBeDefined()
  })

  it("DeepSeek 新模型保留缓存命中/未命中双档（未命中价计费）", () => {
    const flash = TOKEN_PRICE_TABLE.deepseek!["DeepSeek-V4-Flash-Vision-Exp"]!
    expect(flash.inputCnyPer1m).toBe(3.0) // 未命中价（计费用）
    expect(flash.inputCacheHitCnyPer1m).toBe(0.1) // 命中价（备用）
    expect(flash.outputCnyPer1m).toBe(9.0)
  })

  it("算例：DeepSeek-V4-Flash-Vision-Exp 1M 输入 + 1M 输出 = 12 元 ≈ 1.6901 USD", () => {
    const r = computeTokenCost("deepseek", "DeepSeek-V4-Flash-Vision-Exp", {
      promptTokens: 1_000_000,
      completionTokens: 1_000_000,
    })
    expect(r.estimated).toBe(false)
    expect(r.costUsd).toBeCloseTo(12 / USD_TO_CNY_RATE, 4)
  })

  it("算例：kimi-K3 100K 输入 + 50K 输出 = 21*0.1 + 105*0.05 元", () => {
    const r = computeTokenCost("moonshot", "kimi-K3", {
      promptTokens: 100_000,
      completionTokens: 50_000,
    })
    expect(r.estimated).toBe(false)
    expect(r.costUsd).toBeCloseTo((2.1 + 5.25) / USD_TO_CNY_RATE, 4)
  })
})
