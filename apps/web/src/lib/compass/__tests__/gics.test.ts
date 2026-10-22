import { describe, expect, it } from "vitest"
import {
  GICS_SECTORS,
  INDUSTRY_GICS_MAP,
  checkGicsCoverage,
  getGicsForIndustry,
} from "@/lib/compass/gics"
import {
  CN_TOP10_INDUSTRIES,
  HK_TOP20_INDUSTRIES,
  UK_TOP10_INDUSTRIES,
  US_TOP10_INDUSTRIES,
} from "@/lib/compass/country-industry-const"

describe("Compass × GICS 收敛", () => {
  it("GICS 11 个 Sector 齐备且键唯一", () => {
    expect(GICS_SECTORS).toHaveLength(11)
    expect(new Set(GICS_SECTORS.map((s) => s.sector)).size).toBe(11)
    expect(new Set(GICS_SECTORS.map((s) => s.sectorName)).size).toBe(11)
  })

  it("四国行业字典 100% 有 GICS 映射（无遗漏/无非法 sector）", () => {
    const ids = [
      ...HK_TOP20_INDUSTRIES,
      ...CN_TOP10_INDUSTRIES,
      ...US_TOP10_INDUSTRIES,
      ...UK_TOP10_INDUSTRIES,
    ].map((industry) => industry.id)
    expect(new Set(ids).size).toBe(50)
    const coverage = checkGicsCoverage(ids)
    expect(coverage.missing).toEqual([])
    expect(coverage.invalid).toEqual([])
    expect(coverage.sectors.length).toBeGreaterThanOrEqual(8)
  })

  it("关键业态映射符合 GICS 语义", () => {
    expect(getGicsForIndustry("hk-medical-aesthetic")?.sector).toBe("health-care")
    expect(getGicsForIndustry("cn-b2b-industrial")?.sector).toBe("industrials")
    expect(getGicsForIndustry("us-saas-it")?.sector).toBe("information-technology")
    expect(getGicsForIndustry("us-finance-insurance")?.sector).toBe("financials")
    expect(getGicsForIndustry("us-realty-property")?.sector).toBe("real-estate")
    expect(getGicsForIndustry("hk-marketing-mcn")?.sector).toBe("communication-services")
    expect(getGicsForIndustry("cn-fnb-chain")?.sector).toBe("consumer-discretionary")
    expect(getGicsForIndustry("uk-retail-chain")?.sector).toBe("consumer-staples")
  })

  it("未知行业返回 null；映射项均含 industryGroup/vertical", () => {
    expect(getGicsForIndustry("not-exist")).toBeNull()
    for (const [id, mapping] of Object.entries(INDUSTRY_GICS_MAP)) {
      expect(mapping.sectorName.length, id).toBeGreaterThan(0)
      expect(mapping.industryGroup.length, id).toBeGreaterThan(0)
      expect(mapping.vertical.length, id).toBeGreaterThan(0)
    }
  })
})
