import { describe, it, expect } from "vitest"
import { DEFAULT_WEIGHTS, validateWeights, resolveWeights, WEIGHT_KEYS } from "../weights"

describe("weights（权重配置）", () => {
  it("默认权重表加载且和为 1.0", () => {
    const sum = WEIGHT_KEYS.reduce((s, k) => s + DEFAULT_WEIGHTS[k], 0)
    expect(sum).toBeCloseTo(1.0, 10)
    expect(DEFAULT_WEIGHTS.match).toBe(0.25)
    expect(DEFAULT_WEIGHTS.health).toBe(0.2)
  })

  it("无覆盖 → source=default", () => {
    expect(resolveWeights(null).source).toBe("default")
    expect(resolveWeights(undefined).source).toBe("default")
  })

  it("合法覆盖 → source=override", () => {
    const r = resolveWeights({ match: 0.2, risk: 0.2 })
    expect(r.source).toBe("override")
    expect(r.weights.match).toBe(0.2)
    expect(r.weights.risk).toBe(0.2)
  })

  it("负数权重 → 拒绝", () => {
    expect(validateWeights({ ...DEFAULT_WEIGHTS, match: -0.1 }).ok).toBe(false)
  })

  it("和为 0 → 拒绝", () => {
    const zero = { match: 0, quality: 0, evidence: 0, health: 0, cost: 0, latency: 0, risk: 0 }
    expect(validateWeights(zero).ok).toBe(false)
  })

  it("偏离 1.0 → 拒绝并回退默认（fallback-invalid）", () => {
    const r = resolveWeights({ match: 0.9 }) // 和远偏离 1.0
    expect(r.source).toBe("fallback-invalid")
    expect(r.weights).toEqual({ ...DEFAULT_WEIGHTS })
  })
})
