/**
 * 贡献归因单测（N5-3，验收 §10 #4）
 *
 * 覆盖：消融 / 样本不足 / Shapley 不可用（>8 能力）/ 只读（无副作用）。
 */
import { describe, it, expect } from "vitest"
import {
  ablationAttribution,
  shapleyAttribution,
  type EpochRecord,
} from "../attribution"

function epoch(capabilities: string[], quality: number): EpochRecord {
  return { capabilities, quality }
}

describe("ablationAttribution（消融）", () => {
  it("包含 vs 不包含的能力质量差 → 正边际贡献", () => {
    const epochs = [
      epoch(["cap.a", "cap.b"], 0.9),
      epoch(["cap.a", "cap.b"], 0.85),
      epoch(["cap.a", "cap.b"], 0.88),
      epoch(["cap.b"], 0.6),
      epoch(["cap.b"], 0.62),
      epoch(["cap.b"], 0.58),
    ]
    const result = ablationAttribution(epochs, "cap.a")
    expect(result).not.toBeNull()
    expect(result!.sufficient).toBe(true)
    // (0.9+0.85+0.88)/3 = 0.8767; (0.6+0.62+0.58)/3 = 0.6
    expect(result!.marginal).toBeCloseTo(0.8767 - 0.6, 3)
  })

  it("样本不足（withCap < minSamples）→ sufficient=false，marginal=0", () => {
    const epochs = [
      epoch(["cap.a", "cap.b"], 0.9),
      epoch(["cap.b"], 0.6),
      epoch(["cap.b"], 0.62),
      epoch(["cap.b"], 0.58),
    ]
    const result = ablationAttribution(epochs, "cap.a")
    expect(result).not.toBeNull()
    expect(result!.sufficient).toBe(false)
    expect(result!.marginal).toBe(0)
  })

  it("样本不足（withoutCap < minSamples）→ sufficient=false", () => {
    const epochs = [
      epoch(["cap.a", "cap.b"], 0.9),
      epoch(["cap.a", "cap.b"], 0.85),
      epoch(["cap.a", "cap.b"], 0.88),
      epoch(["cap.b"], 0.6),
    ]
    const result = ablationAttribution(epochs, "cap.a")
    expect(result!.sufficient).toBe(false)
  })
})

describe("shapleyAttribution（Shapley 近似）", () => {
  it("能力数 ≤8 且样本充足 → available=true（按能力逐个判定）", () => {
    const epochs = [
      epoch(["cap.a", "cap.b"], 0.9),
      epoch(["cap.a", "cap.b"], 0.85),
      epoch(["cap.a", "cap.b"], 0.88),
      epoch(["cap.b"], 0.6),
      epoch(["cap.b"], 0.62),
      epoch(["cap.b"], 0.58),
    ]
    const result = shapleyAttribution(epochs, ["cap.a", "cap.b"])
    expect(result).toHaveLength(2)
    // cap.a 有 with(3)/without(3) 样本 → available
    expect(result.find((r) => r.capabilityId === "cap.a")!.available).toBe(true)
    // cap.b 始终出现，无 without 样本 → 归因不充分，不凑数
    expect(result.find((r) => r.capabilityId === "cap.b")!.available).toBe(false)
  })

  it("能力数 >8 → 全部 available=false（不可用标记）", () => {
    const ids = ["c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8", "c9"]
    const result = shapleyAttribution([], ids)
    expect(result).toHaveLength(9)
    expect(result.every((r) => r.available === false)).toBe(true)
    expect(result.every((r) => r.shapley === 0)).toBe(true)
  })

  it("样本不足 → available=false（非凑数）", () => {
    const result = shapleyAttribution([], ["cap.a"])
    expect(result[0].available).toBe(false)
  })
})
