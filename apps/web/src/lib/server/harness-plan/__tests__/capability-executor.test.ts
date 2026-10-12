import { describe, it, expect } from "vitest"
import { resolveEntryRef, executeCapabilitySkill } from "../capability-executor"

describe("capability-executor（N3 真实执行路径）", () => {
  it("resolveEntryRef：解析 packId + skillId", () => {
    expect(resolveEntryRef("industry-packs/foreign-trade/skills/inquiry-grade.yaml")).toEqual({
      packId: "foreign-trade",
      skillId: "inquiry-grade",
    })
  })

  it("executeCapabilitySkill：真实读 YAML 并解析 skill 元数据", () => {
    const result = executeCapabilitySkill(
      "industry-packs/foreign-trade/skills/inquiry-grade.yaml",
      "n-cap",
    )
    expect(result.status).toBe("success")
    expect(result.output.skillId).toBe("inquiry-grade")
    expect(result.output.skillName).toBe("询盘深度分析")
    expect(result.output.skillVersion).toBe("1.0.0")
    expect(Array.isArray(result.output.outputContract)).toBe(true)
    expect(result.output.outputContract).toContain("scoreCard")
    expect(result.evidenceRefs).toContain("skill:inquiry-grade@1.0.0")
    expect(result.metrics.durationMs).toBeGreaterThanOrEqual(0)
  })

  it("executeCapabilitySkill：无效 entryRef → failed", () => {
    const result = executeCapabilitySkill("industry-packs/foreign-trade/skills/nonexistent.yaml", "n-cap")
    expect(result.status).toBe("failed")
    expect(result.failureReason).toContain("SKILL_LOAD_FAILED")
  })
})
