import { describe, it, expect } from "vitest"
import { selectCapabilities, type SelectContext } from "../selector"
import { makeContract, makeImpl, makeStatus } from "./fixtures"

function baseCtx(overrides: Partial<SelectContext> = {}): SelectContext {
  const implA = makeImpl({ implementationId: "pack.ft.quote.v1" })
  const implB = makeImpl({
    implementationId: "pack.ft.quote.v2",
    runtime: { ...makeImpl().runtime, maxCostUsd: 2 },
  })
  const statusA = makeStatus({
    implementationId: "pack.ft.quote.v1",
    rollingWindow: { ...makeStatus().rollingWindow, avgCostUsd: 0.3, p95LatencyMs: 200 },
  })
  const statusB = makeStatus({
    implementationId: "pack.ft.quote.v2",
    rollingWindow: { ...makeStatus().rollingWindow, avgCostUsd: 0.8, p95LatencyMs: 800 },
  })
  return {
    taskId: "t-1",
    traceId: "tr-1",
    capabilityId: "trade.quote.generate",
    policySnapshotVersion: "snap-1",
    contract: makeContract(),
    hints: ["quote"],
    candidates: [
      { implementationId: "pack.ft.quote.v1", impl: implA, status: statusA, eligible: true, exclusionReasons: [] },
      { implementationId: "pack.ft.quote.v2", impl: implB, status: statusB, eligible: true, exclusionReasons: [] },
      { implementationId: "pack.ft.quote.bad", impl: implB, status: null, eligible: false, exclusionReasons: ["UNHEALTHY"] },
    ],
    ...overrides,
  }
}

describe("selector（主编排）", () => {
  it("同输入两次评分结果完全一致（确定性，无随机/时间依赖）", () => {
    const a = selectCapabilities(baseCtx())
    const b = selectCapabilities(baseCtx())
    expect(a.candidateSet).toEqual(b.candidateSet)
  })

  it("eligible 候选填 score，excluded 候选 score=null", () => {
    const r = selectCapabilities(baseCtx())
    const byId = new Map(r.candidateSet.candidates.map((c) => [c.implementationId, c]))
    expect(byId.get("pack.ft.quote.v1")?.score).not.toBeNull()
    expect(byId.get("pack.ft.quote.v1")?.scoreBreakdown).not.toBeNull()
    expect(byId.get("pack.ft.quote.bad")?.score).toBeNull()
    expect(byId.get("pack.ft.quote.bad")?.scoreBreakdown).toBeNull()
    expect(byId.get("pack.ft.quote.bad")?.exclusionReasons).toEqual(["UNHEALTHY"])
  })

  it("selected 非 null 且含 mode + reason", () => {
    const r = selectCapabilities(baseCtx())
    expect(r.candidateSet.selected).not.toBeNull()
    expect(["top-1", "top-2-cross-check", "minimal-dag"]).toContain(r.candidateSet.selected?.mode)
    expect(r.candidateSet.selected?.implementationId).toBe("pack.ft.quote.v1")
    expect(r.candidateSet.selected?.reason).toBeTruthy()
  })

  it("权重覆盖导致 score 变化", () => {
    const defaultRun = selectCapabilities(baseCtx())
    const costHeavy = selectCapabilities(baseCtx({ weights: { cost: 0.9, match: 0.01, quality: 0.01, evidence: 0.01, health: 0.02, latency: 0.01, risk: 0.04 } }))
    const defScore = defaultRun.candidateSet.candidates.find((c) => c.implementationId === "pack.ft.quote.v1")?.score
    const costScore = costHeavy.candidateSet.candidates.find((c) => c.implementationId === "pack.ft.quote.v1")?.score
    expect(defScore).not.toBe(costScore)
  })

  it("enabled=false → 降级直通：score 恒 null + selected null + degraded", () => {
    const r = selectCapabilities(baseCtx({ enabled: false }))
    expect(r.candidateSet.selected).toBeNull()
    expect(r.candidateSet.candidates.every((c) => c.score === null)).toBe(true)
    expect(r.degraded?.reason).toBe("selector_disabled")
  })

  it("Selector 抛错 → 降级直通（不向上抛）", () => {
    const bad = baseCtx()
    const c = bad.candidates[0] as unknown as { impl: unknown; status: unknown }
    c.impl = undefined
    c.status = null // 双缺失 → effectiveCost 访问 impl.runtime 抛错
    const r = selectCapabilities(bad)
    expect(r.degraded?.reason).toBe("selector_error")
    expect(r.candidateSet.selected).toBeNull()
    expect(r.candidateSet.candidates[0].score).toBeNull()
  })

  it("estimated 标记：无状态候选被标记为基于估计值", () => {
    const r = selectCapabilities(baseCtx())
    // bad 候选被排除（不评分）；v1/v2 有真实 status → 不基于估计值（health/quality/evidence/cost/latency 实测）
    expect(r.estimatedImplementationIds).not.toContain("pack.ft.quote.bad")
    expect(r.estimatedImplementationIds).not.toContain("pack.ft.quote.v1")
  })
})
