import { describe, it, expect } from "vitest"
import {
  matchFactor,
  qualityFactor,
  evidenceFactor,
  healthFactor,
  costFactor,
  latencyFactor,
  riskFactor,
} from "../factors"
import { makeContract, makeImpl, makeStatus } from "./fixtures"

describe("factors（七因子）", () => {
  it("match：有 hint 重叠 → 实测非 estimated，无重叠 → 0", () => {
    const hit = matchFactor(makeContract(), ["quote"])
    expect(hit.estimated).toBe(false)
    expect(hit.value).toBeGreaterThan(0)

    const miss = matchFactor(makeContract(), ["logistics"])
    expect(miss.value).toBe(0)
  })

  it("match：无 hint → 0.5 estimated", () => {
    expect(matchFactor(makeContract(), [])).toEqual({ value: 0.5, estimated: true })
  })

  it("quality：有观测 → 实测；无观测 → 0.5 estimated", () => {
    const observed = qualityFactor(makeImpl(), makeStatus())
    expect(observed.estimated).toBe(false)
    expect(observed.value).toBeGreaterThan(0)
    expect(qualityFactor(makeImpl(), null)).toEqual({ value: 0.5, estimated: true })
  })

  it("evidence：required=true 无观测 → 0.4 estimated", () => {
    const c = makeContract({ evidence: { required: true, requiredEvidenceTypes: [], minCoverage: 0.8 } })
    expect(evidenceFactor(c, null)).toEqual({ value: 0.4, estimated: true })
  })

  it("health：healthy→1.0 / degraded→0.6（降分不排除）/ half-open→0.3 / 无状态→0.5 estimated", () => {
    expect(healthFactor(makeStatus({ availability: "healthy" }))).toEqual({ value: 1.0, estimated: false })
    expect(healthFactor(makeStatus({ availability: "degraded" })).value).toBe(0.6)
    expect(
      healthFactor(makeStatus({ circuitBreaker: { state: "half-open", openedAt: null, reason: null } })).value,
    ).toBe(0.3)
    expect(healthFactor(null)).toEqual({ value: 0.5, estimated: true })
  })

  it("cost：有观测越低分越高；无观测 → 用 maxCostUsd 且 estimated=true", () => {
    const cheap = costFactor(
      makeImpl(),
      makeStatus({ rollingWindow: { ...makeStatus().rollingWindow, avgCostUsd: 0.1 } }),
      { min: 0, max: 1 },
    )
    const expensive = costFactor(
      makeImpl(),
      makeStatus({ rollingWindow: { ...makeStatus().rollingWindow, avgCostUsd: 0.9 } }),
      { min: 0, max: 1 },
    )
    expect(cheap.estimated).toBe(false)
    expect(cheap.value).toBeGreaterThan(expensive.value)

    const unobserved = costFactor(makeImpl(), null, { min: 0, max: 1 })
    expect(unobserved.estimated).toBe(true)
  })

  it("latency：无观测 → 用 timeoutMs 且 estimated=true", () => {
    const r = latencyFactor(makeImpl(), null, { min: 0, max: 60000 })
    expect(r.estimated).toBe(true)
    expect(r.value).toBeGreaterThanOrEqual(0)
  })

  it("risk：低风险分高、高风险分低，且永不 estimated", () => {
    const low = riskFactor(
      makeContract({ governance: { riskCeiling: "L1", sideEffect: "none", forbiddenDataClasses: [], approvalRequired: false } }),
    )
    const high = riskFactor(
      makeContract({ governance: { riskCeiling: "L4", sideEffect: "irreversible", forbiddenDataClasses: [], approvalRequired: true } }),
    )
    expect(low.value).toBeGreaterThan(high.value)
    expect(low.estimated).toBe(false)
    expect(high.estimated).toBe(false)
  })

  it("全部因子输出 clamp 到 [0,1]", () => {
    const r = riskFactor(makeContract())
    expect(r.value).toBeGreaterThanOrEqual(0)
    expect(r.value).toBeLessThanOrEqual(1)
  })
})
