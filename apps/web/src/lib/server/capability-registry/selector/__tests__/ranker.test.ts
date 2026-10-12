import { describe, it, expect } from "vitest"
import { rankAndSelect, sortCandidates, isHighRisk } from "../ranker"
import { makeContract, makeImpl } from "./fixtures"
import type { ScoredCandidate } from "../scorer"

function sc(implementationId: string, score: number): ScoredCandidate {
  return {
    implementationId,
    score,
    scoreBreakdown: { match: 0.5, quality: 0.5, evidence: 0.5, health: 0.5, cost: 0.5, latency: 0.5, risk: 0.5 },
    estimated: false,
  }
}

const lowRiskContract = makeContract() // L2 / proposal / approvalRequired=false
const highRiskContract = makeContract({
  governance: { riskCeiling: "L4", sideEffect: "irreversible", forbiddenDataClasses: [], approvalRequired: true },
})

describe("ranker（排序 + 模式判定）", () => {
  it("排序：score 降序，同分按 implementationId 升序（确定性）", () => {
    const sorted = sortCandidates([sc("b", 0.5), sc("a", 0.8), sc("c", 0.8)])
    expect(sorted.map((s) => s.implementationId)).toEqual(["a", "c", "b"])
  })

  it("空候选 → selection null", () => {
    const r = rankAndSelect([], { top2GapThreshold: 0.05 }, lowRiskContract, new Map())
    expect(r.selection).toBeNull()
  })

  it("R1：低风险 → top-1", () => {
    const r = rankAndSelect(
      [sc("a", 0.9), sc("b", 0.6)],
      { top2GapThreshold: 0.05 },
      lowRiskContract,
      new Map([["a", makeImpl()], ["b", makeImpl()]]),
    )
    expect(r.selection?.mode).toBe("top-1")
    expect(r.selection?.implementationId).toBe("a")
  })

  it("R2：高风险且前两名分差 ≤ 阈值 → top-2-cross-check", () => {
    const r = rankAndSelect(
      [sc("a", 0.9), sc("b", 0.88)],
      { top2GapThreshold: 0.05 },
      highRiskContract,
      new Map([["a", makeImpl()], ["b", makeImpl()]]),
    )
    expect(r.selection?.mode).toBe("top-2-cross-check")
  })

  it("R2 不触发：高风险但分差大 → top-1", () => {
    const r = rankAndSelect(
      [sc("a", 0.9), sc("b", 0.5)],
      { top2GapThreshold: 0.05 },
      highRiskContract,
      new Map([["a", makeImpl()], ["b", makeImpl()]]),
    )
    expect(r.selection?.mode).toBe("top-1")
  })

  it("R3：选中实现为 workflow → minimal-dag（优先级高于 R2）", () => {
    const workflowImpl = makeImpl({ runtime: { ...makeImpl().runtime, kind: "orrix-core-workflow" } })
    const r = rankAndSelect(
      [sc("a", 0.9), sc("b", 0.88)],
      { top2GapThreshold: 0.05 },
      highRiskContract,
      new Map([["a", workflowImpl], ["b", makeImpl()]]),
    )
    expect(r.selection?.mode).toBe("minimal-dag")
  })

  it("R3：选中实现含 fallback.targets → minimal-dag", () => {
    const withFallback = makeImpl({ fallback: { mode: "fallback", targets: ["x.y.z"] } })
    const r = rankAndSelect(
      [sc("a", 0.9)],
      { top2GapThreshold: 0.05 },
      lowRiskContract,
      new Map([["a", withFallback]]),
    )
    expect(r.selection?.mode).toBe("minimal-dag")
  })

  it("isHighRisk 判定", () => {
    expect(isHighRisk(lowRiskContract)).toBe(false)
    expect(isHighRisk(highRiskContract)).toBe(true)
    expect(isHighRisk(makeContract({ governance: { ...lowRiskContract.governance, approvalRequired: true } }))).toBe(true)
  })
})
