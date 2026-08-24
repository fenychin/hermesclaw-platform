/**
 * CC-3 契约测试 —— 获客纯逻辑（去重 / 字段最小化 / 可解释评分 / 导入校验）
 *
 * 覆盖（ORRIX CC-3）：
 *   1. 重复线索去重
 *   2. 无证据拒绝
 *   3. 超过 20 条拒绝
 *   4. 未批准 source 拒绝（禁止爬虫）
 *   5. 字段最小化
 *   6. 可解释评分（分数/理由/风险标签/证据/模型版本）
 */
import { describe, it, expect } from "vitest"
import {
  validateProspectImport,
  normalizeProspectKey,
  dedupeProspects,
  minimizeProspectFields,
  scoreAgainstIcp,
  checkSuppression,
  generateOutreachDraft,
  computeDraftDiff,
  MAX_PROSPECT_IMPORT,
  type ProspectRaw,
} from "@foreign-trade/growth-logic"

function raw(overrides: Partial<ProspectRaw> = {}): ProspectRaw {
  return {
    companyName: "BrightPath Trading LLC",
    country: "US",
    source: "test-source",
    sourceEvidenceRefs: ["evt-1"],
    ...overrides,
  }
}

describe("线索去重（CC-3）", () => {
  it("归一化键忽略大小写与多余空白", () => {
    expect(normalizeProspectKey({ companyName: "  BrightPath  Trading LLC ", country: "us" }))
      .toBe(normalizeProspectKey({ companyName: "brightpath trading llc", country: "US" }))
  })

  it("重复线索被去重，返回重复键列表", () => {
    const { unique, duplicates } = dedupeProspects([
      raw(),
      raw(), // 完全重复
      raw({ companyName: "ACME Corp" }),
    ])
    expect(unique.length).toBe(2)
    expect(duplicates.length).toBe(1)
  })
})

describe("导入校验（CC-3 负路径）", () => {
  const base = {
    source: "test-source",
    sourcePolicyId: "sp-1",
    evidenceRefs: ["evt-1"],
    prospects: [raw()],
  }

  it("无证据被拒", () => {
    const r = validateProspectImport({ ...base, evidenceRefs: [] })
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/证据/)
  })

  it("超过 20 条被拒", () => {
    const prospects = Array.from({ length: MAX_PROSPECT_IMPORT + 1 }, (_, i) =>
      raw({ companyName: `Company ${i}` }),
    )
    const r = validateProspectImport({ ...base, prospects })
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/上限/)
  })

  it("未批准 source 被拒（禁止爬虫）", () => {
    const r = validateProspectImport({ ...base, source: "crawler" })
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/未获批准/)
  })

  it("合法输入通过", () => {
    expect(validateProspectImport(base).ok).toBe(true)
  })
})

describe("字段最小化（CC-3）", () => {
  it("仅保留合规必需字段", () => {
    const minimized = minimizeProspectFields({
      ...raw(),
      extraField: "should-drop" as unknown as undefined,
    })
    expect(minimized).toHaveProperty("companyName")
    expect(minimized).toHaveProperty("country")
    expect(minimized).not.toHaveProperty("extraField")
  })
})

describe("可解释评分（CC-3）", () => {
  const ctx = {
    icp: { countries: ["US", "CA"], jobTitles: ["procurement", "sourcing"] },
    modelVersion: "growth-scoring-v1",
  }

  it("命中 ICP 国家+岗位 → 高分", () => {
    const s = scoreAgainstIcp(raw({ country: "US", contactName: "Procurement Manager" }), ctx)
    expect(s.score).toBeGreaterThanOrEqual(80)
    expect(s.reasoning).toContain("命中 ICP 目标市场")
    expect(s.modelVersion).toBe("growth-scoring-v1")
  })

  it("非 ICP 国家 → 低分 + country-mismatch 风险标签", () => {
    const s = scoreAgainstIcp(raw({ country: "CN", sourceEvidenceRefs: [] }), ctx)
    expect(s.riskTags).toContain("country-mismatch")
    expect(s.score).toBeLessThan(50)
  })

  it("证据锚定 +20 分，无证据则不锚定", () => {
    const withEvidence = scoreAgainstIcp(raw({ sourceEvidenceRefs: ["evt-1"] }), ctx)
    const noEvidence = scoreAgainstIcp(raw({ sourceEvidenceRefs: [] }), ctx)
    expect(withEvidence.evidenceRefs.length).toBeGreaterThan(0)
    expect(noEvidence.evidenceRefs.length).toBe(0)
  })
})

describe("压制名单检查（CC-4）", () => {
  const list = ["spam@example.com", "@blocked-domain.com"]

  it("精确匹配收件人被压制", () => {
    expect(checkSuppression("spam@example.com", list).suppressed).toBe(true)
  })

  it("域名匹配被压制（大小写不敏感）", () => {
    expect(checkSuppression("user@Blocked-Domain.com", list).suppressed).toBe(true)
  })

  it("未命中时放行", () => {
    expect(checkSuppression("good@ok.com", list).suppressed).toBe(false)
  })
})

describe("证据锚定草稿（CC-4）", () => {
  it("生成含证据引用的草稿", () => {
    const r = generateOutreachDraft({
      companyName: "BrightPath Trading LLC",
      contactName: "Sam",
      icpName: "北美工业品采购商",
      evidenceRefs: ["evt-1", "evt-2"],
      sellingPoints: ["快速交期"],
    })
    expect(r.subject).toContain("BrightPath")
    expect(r.body).toContain("北美工业品采购商")
    expect(r.citations).toEqual(["[1]", "[2]"])
  })

  it("无证据时不生成证据段落", () => {
    const r = generateOutreachDraft({
      companyName: "ACME",
      icpName: "X",
      evidenceRefs: [],
    })
    expect(r.body).not.toContain("依据已核实")
    expect(r.citations).toEqual([])
  })
})

describe("草稿 diff（CC-4）", () => {
  it("相同内容无 diff", () => {
    expect(computeDraftDiff("a\nb", "a\nb")).toBe("")
  })

  it("人工修改产生增删行", () => {
    const diff = computeDraftDiff("line1\nline2", "line1\nline2-edited")
    expect(diff).toContain("- line2")
    expect(diff).toContain("+ line2-edited")
  })
})
