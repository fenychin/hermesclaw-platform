/**
 * 晋升门禁判定器单测（N5-3，验收 §10 #3）
 *
 * 覆盖：硬门禁短路 / 样本量不足 / 软门禁不足 / 达标 eligible。
 */
import { describe, it, expect } from "vitest"
import type { CapabilityRuntimeStatusV1 } from "@orrix/agent-os/event-contracts"
import {
  evaluatePromotionGate,
  HARD_BLOCK_INCIDENTS,
  type PromotionGateInput,
} from "../promotion-gate"

function makeStatus(overrides: Partial<CapabilityRuntimeStatusV1> = {}): CapabilityRuntimeStatusV1 {
  return {
    implementationId: "pack.foreign-trade.quote.generate.v1",
    observedAt: "2026-08-13T00:00:00.000Z",
    availability: "healthy",
    activeInstances: 1,
    rollingWindow: {
      windowMinutes: 60,
      sampleSize: 100,
      successRate: 0.99,
      schemaPassRate: 0.95,
      evidenceCoverage: 0.85,
      policyViolationRate: 0.01,
      p50LatencyMs: 200,
      p95LatencyMs: 400,
      avgCostUsd: 0.5,
      humanOverrideRate: 0.02,
    },
    circuitBreaker: { state: "closed", openedAt: null, reason: null },
    ...overrides,
  }
}

function baseInput(overrides: Partial<PromotionGateInput> = {}): PromotionGateInput {
  return {
    from: "canary",
    to: "active",
    runtimeStatus: makeStatus(),
    safetyIncidents: [],
    minSampleSize: 100,
    thresholds: {
      minSchemaPassRate: 0.9,
      minEvidenceCoverage: 0.8,
      maxPolicyViolationRate: 0.05,
      maxHumanOverrideRate: 0.1,
      maxP95LatencyMs: 800,
      maxAvgCostUsd: 1.0,
    },
    ...overrides,
  }
}

describe("promotion-gate", () => {
  it("硬门禁短路：security 事故一票否决，不参与后续加权", () => {
    const result = evaluatePromotionGate(
      baseInput({ safetyIncidents: ["security"] }),
    )
    expect(result.eligible).toBe(false)
    expect(result.insufficientData).toBe(false)
    expect(result.blockedReasons).toContain("HARD_BLOCK:security")
    expect(result.gateResults.some((g) => g.gate === "hard_block" && !g.passed)).toBe(true)
  })

  it("硬门禁短路：即使样本量不足也不返回 insufficient_data（硬门禁优先）", () => {
    const result = evaluatePromotionGate(
      baseInput({ safetyIncidents: ["forged-receipt"], runtimeStatus: null }),
    )
    expect(result.eligible).toBe(false)
    expect(result.insufficientData).toBe(false)
    expect(result.blockedReasons).toContain("HARD_BLOCK:forged-receipt")
  })

  it("样本量不足：status=null → insufficient_data", () => {
    const result = evaluatePromotionGate(baseInput({ runtimeStatus: null }))
    expect(result.eligible).toBe(false)
    expect(result.insufficientData).toBe(true)
    expect(result.blockedReasons).toContain("INSUFFICIENT_DATA")
  })

  it("样本量不足：sampleSize < minSampleSize → insufficient_data", () => {
    const result = evaluatePromotionGate(
      baseInput({
        runtimeStatus: makeStatus({ rollingWindow: { ...makeStatus().rollingWindow, sampleSize: 10 } }),
        minSampleSize: 100,
      }),
    )
    expect(result.eligible).toBe(false)
    expect(result.insufficientData).toBe(true)
    expect(result.gateResults.some((g) => g.gate === "sample_size" && !g.passed)).toBe(true)
  })

  it("软门禁不足：schemaPassRate 低于阈值 → 不达标，非 insufficient_data", () => {
    const result = evaluatePromotionGate(
      baseInput({
        runtimeStatus: makeStatus({ rollingWindow: { ...makeStatus().rollingWindow, schemaPassRate: 0.5 } }),
      }),
    )
    expect(result.eligible).toBe(false)
    expect(result.insufficientData).toBe(false)
    expect(result.blockedReasons).toContain("SOFT_GATE:schema_pass_rate")
  })

  it("软门禁不足：policyViolationRate 超阈值 → 不达标", () => {
    const result = evaluatePromotionGate(
      baseInput({
        runtimeStatus: makeStatus({ rollingWindow: { ...makeStatus().rollingWindow, policyViolationRate: 0.3 } }),
      }),
    )
    expect(result.eligible).toBe(false)
    expect(result.blockedReasons).toContain("SOFT_GATE:policy_violation")
  })

  it("达标：全部软门禁通过 → eligible=true", () => {
    const result = evaluatePromotionGate(baseInput())
    expect(result.eligible).toBe(true)
    expect(result.insufficientData).toBe(false)
    expect(result.blockedReasons).toEqual([])
  })

  it("HARD_BLOCK_INCIDENTS 包含四类事故", () => {
    expect(HARD_BLOCK_INCIDENTS).toEqual(["security", "compliance", "cross-tenant", "forged-receipt"])
  })
})
