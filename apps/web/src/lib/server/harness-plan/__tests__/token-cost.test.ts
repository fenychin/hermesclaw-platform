import { describe, it, expect } from "vitest"
import { computeTokenCost, TOKEN_PRICE_TABLE } from "../token-cost"

describe("token-cost（N5-1）", () => {
  it("token 级计费：deepseek-chat 44 输入 + 323 输出", () => {
    const r = computeTokenCost("deepseek", "deepseek-chat", { promptTokens: 44, completionTokens: 323 })
    expect(r.estimated).toBe(false)
    // 44/1000*0.00027 + 323/1000*0.0011 = 0.0000119 + 0.0003553 ≈ 0.000367
    expect(r.costUsd).toBeCloseTo(0.000367, 6)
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

  it("单价表含 deepseek + anthropic", () => {
    expect(TOKEN_PRICE_TABLE.deepseek?.["deepseek-chat"]).toBeDefined()
    expect(TOKEN_PRICE_TABLE.anthropic?.["claude-sonnet-4-6"]).toBeDefined()
  })
})
