/**
 * Scorecard 五维聚合生成器单测（N5-3，验收 §10 #2）
 *
 * 覆盖：五维实测 / 样本量=0 全维度 insufficient_data / 事故 → safety=0 /
 *       归因不充分 → contribution insufficient / EvaluationReport 映射。
 */
import { describe, it, expect, vi } from "vitest"
import type { CapabilityRuntimeStatusV1 } from "@orrix/agent-os/event-contracts"
import { EvaluationReportSchema } from "@orrix/agent-os/event-contracts"
import {
  buildScorecard,
  computeDimensions,
  toEvaluationReport,
  type ScorecardConfig,
  type ScorecardDataSource,
} from "../scorecard-builder"
import type { AttributionResult } from "../attribution"

const thresholds: ScorecardConfig["thresholds"] = {
  minSchemaPassRate: 0.9,
  minEvidenceCoverage: 0.8,
  maxPolicyViolationRate: 0.05,
  maxHumanOverrideRate: 0.1,
  maxP95LatencyMs: 800,
  maxAvgCostUsd: 1.0,
}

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

function byDimension(dims: ReturnType<typeof computeDimensions>, name: string) {
  return dims.find((d) => d.dimension === name)!
}

describe("computeDimensions（五维纯函数）", () => {
  it("有观测 + 归因充分 → 五维全部 measured", () => {
    const contribution: AttributionResult = { capabilityId: "cap.a", marginal: 0.1, sufficient: true }
    const dims = computeDimensions(makeStatus(), [], contribution, thresholds)
    expect(dims).toHaveLength(5)
    for (const d of dims) {
      expect(d.status, `维度 ${d.dimension} 应实测`).toBe("measured")
      expect(d.value).not.toBeNull()
    }
  })

  it("样本量=0（无观测）→ quality/efficiency/routing/contribution insufficient_data", () => {
    const status = makeStatus({ rollingWindow: { ...makeStatus().rollingWindow, sampleSize: 0 } })
    const dims = computeDimensions(status, [], null, thresholds)
    expect(byDimension(dims, "quality").status).toBe("insufficient_data")
    expect(byDimension(dims, "efficiency").status).toBe("insufficient_data")
    expect(byDimension(dims, "routing").status).toBe("insufficient_data")
    expect(byDimension(dims, "contribution").status).toBe("insufficient_data")
    expect(byDimension(dims, "safety").status).toBe("insufficient_data")
    // 无数据不评分：value 为 null，非默认值凑数
    for (const d of dims) expect(d.value).toBeNull()
  })

  it("status=null → 全维度 insufficient_data", () => {
    const dims = computeDimensions(null, [], null, thresholds)
    for (const d of dims) {
      expect(d.status).toBe("insufficient_data")
      expect(d.value).toBeNull()
    }
  })

  it("安全事故 → safety=0（measured），其余照常", () => {
    const dims = computeDimensions(makeStatus(), ["security"], null, thresholds)
    const safety = byDimension(dims, "safety")
    expect(safety.status).toBe("measured")
    expect(safety.value).toBe(0)
  })

  it("归因不充分 → contribution insufficient_data", () => {
    const dims = computeDimensions(makeStatus(), [], { capabilityId: "cap.a", marginal: 0, sufficient: false }, thresholds)
    expect(byDimension(dims, "contribution").status).toBe("insufficient_data")
  })
})

describe("buildScorecard（编排 DI）", () => {
  function stubDeps(overrides: Partial<ScorecardDataSource> = {}): ScorecardDataSource {
    return {
      getRuntimeStatus: vi.fn().mockResolvedValue(null),
      getSafetyIncidents: vi.fn().mockResolvedValue([]),
      getHistoricalEpochs: vi.fn().mockResolvedValue([]),
      ...overrides,
    }
  }

  const config: ScorecardConfig = { minSampleSize: 100, thresholds }

  it("无观测 → sampleSize=0，门禁 insufficient_data，全维度 insufficient_data", async () => {
    const result = await buildScorecard(stubDeps(), config, {
      workspaceId: "default",
      capabilityId: "cap.a",
      implementationId: "impl.a",
      from: "canary",
      to: "active",
    })
    expect(result.sampleSize).toBe(0)
    expect(result.gate.insufficientData).toBe(true)
    expect(result.gate.eligible).toBe(false)
    for (const d of result.dimensions) expect(d.status).toBe("insufficient_data")
    expect(result.weightSuggestion.basis).toBe("insufficient_data")
  })

  it("有观测 + 达标 → 门禁 eligible，五维 measured，权重建议 attribution", async () => {
    const status = makeStatus()
    const deps = stubDeps({
      getRuntimeStatus: vi.fn().mockResolvedValue(status),
      getHistoricalEpochs: vi.fn().mockResolvedValue([
        { capabilities: ["cap.a", "cap.b"], quality: 0.9 },
        { capabilities: ["cap.a", "cap.b"], quality: 0.85 },
        { capabilities: ["cap.a", "cap.b"], quality: 0.88 },
        { capabilities: ["cap.b"], quality: 0.6 },
        { capabilities: ["cap.b"], quality: 0.62 },
        { capabilities: ["cap.b"], quality: 0.58 },
      ]),
    })
    const result = await buildScorecard(deps, config, {
      workspaceId: "default",
      capabilityId: "cap.a",
      implementationId: "impl.a",
      from: "canary",
      to: "active",
    })
    expect(result.sampleSize).toBe(100)
    expect(result.gate.eligible).toBe(true)
    expect(result.gate.insufficientData).toBe(false)
    for (const d of result.dimensions) expect(d.status).toBe("measured")
    expect(result.weightSuggestion.basis).toBe("attribution")
  })
})

describe("toEvaluationReport（载体映射）", () => {
  it("映射为 reportType=capability_scorecard，样本量/五维/置信度进 analysisTrace", async () => {
    const deps: ScorecardDataSource = {
      getRuntimeStatus: vi.fn().mockResolvedValue(null),
      getSafetyIncidents: vi.fn().mockResolvedValue([]),
      getHistoricalEpochs: vi.fn().mockResolvedValue([]),
    }
    const result = await buildScorecard(deps, { minSampleSize: 100, thresholds }, {
      workspaceId: "default",
      capabilityId: "cap.a",
      implementationId: "impl.a",
      from: "canary",
      to: "active",
    })
    const report = toEvaluationReport(result)
    expect(report.reportType).toBe("capability_scorecard")
    expect(report.analysis.sampleSize).toBe(0)
    expect(report.analysis.confidence).toBe("insufficient_data")
    expect(report.analysis.dimensions).toHaveLength(5)
    // 通过契约校验（不破坏 EvaluationReport shape）
    expect(() => EvaluationReportSchema.parse(report)).not.toThrow()
  })

  it("达标 → status=passed，报告通过契约校验", async () => {
    const status = makeStatus()
    const deps: ScorecardDataSource = {
      getRuntimeStatus: vi.fn().mockResolvedValue(status),
      getSafetyIncidents: vi.fn().mockResolvedValue([]),
      // 提供充分历史 Epoch，使 contribution 维度也有实测 → 五维全 measured → confidence high
      getHistoricalEpochs: vi.fn().mockResolvedValue([
        { capabilities: ["cap.a", "cap.b"], quality: 0.9 },
        { capabilities: ["cap.a", "cap.b"], quality: 0.85 },
        { capabilities: ["cap.a", "cap.b"], quality: 0.88 },
        { capabilities: ["cap.b"], quality: 0.6 },
        { capabilities: ["cap.b"], quality: 0.62 },
        { capabilities: ["cap.b"], quality: 0.58 },
      ]),
    }
    const result = await buildScorecard(deps, { minSampleSize: 100, thresholds }, {
      workspaceId: "default",
      capabilityId: "cap.a",
      implementationId: "impl.a",
      from: "canary",
      to: "active",
    })
    const report = toEvaluationReport(result)
    expect(report.status).toBe("passed")
    expect(report.analysis.confidence).toBe("high")
    expect(() => EvaluationReportSchema.parse(report)).not.toThrow()
  })
})
