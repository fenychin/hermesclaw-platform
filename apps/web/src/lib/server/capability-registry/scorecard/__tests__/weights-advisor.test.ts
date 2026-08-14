/**
 * 权重校准建议器单测（N5-3，验收 §10 #5）
 *
 * 覆盖：样本不足 → insufficient_data；样本充分 → attribution；只产提案不改配置。
 */
import { describe, it, expect } from "vitest"
import { DEFAULT_WEIGHTS } from "../../selector/weights"
import { suggestWeights } from "../weights-advisor"
import type { AttributionResult } from "../attribution"

describe("suggestWeights（权重建议器）", () => {
  it("归因样本不足 → basis=insufficient_data，不产假建议", () => {
    const attribution: AttributionResult[] = [
      { capabilityId: "cap.a", marginal: 0, sufficient: false },
    ]
    const result = suggestWeights(attribution, { ...DEFAULT_WEIGHTS })
    expect(result.basis).toBe("insufficient_data")
    expect(result.weights).toEqual(DEFAULT_WEIGHTS)
    expect(result.reason).toContain("不足")
  })

  it("空归因列表 → basis=insufficient_data", () => {
    const result = suggestWeights([], { ...DEFAULT_WEIGHTS })
    expect(result.basis).toBe("insufficient_data")
  })

  it("归因充分（含正/负边际）→ basis=attribution，不直接改权重", () => {
    const attribution: AttributionResult[] = [
      { capabilityId: "cap.a", marginal: 0.1, sufficient: true },
      { capabilityId: "cap.b", marginal: -0.05, sufficient: true },
    ]
    const current = { ...DEFAULT_WEIGHTS }
    const result = suggestWeights(attribution, current)
    expect(result.basis).toBe("attribution")
    expect(result.reason).toContain("1 个能力正边际")
    expect(result.reason).toContain("1 个负边际")
    // 只产提案：权重表不变，需治理审批后生效
    expect(result.weights).toEqual(current)
  })
})
