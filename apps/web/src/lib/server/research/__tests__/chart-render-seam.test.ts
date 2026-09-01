import { describe, it, expect } from "vitest"
import { normalizeJsonToContract } from "../normalize-llm-response"
import {
  RenderHtmlResponseSchema,
  type HtmlSection,
} from "@orrix/agent-os/event-contracts"
import { buildHtmlFromSections } from "@/components/research/preview-stage"

/**
 * 端到端接缝测试（2026-09-01 图表渲染问题诊断）：
 * 模拟 LLM 真实输出形态（含畸形图表数据），
 * 驱动 normalize → zod 契约校验 → buildHtmlFromSections 全链，
 * 断言 5 类图表 DOM 出现在最终 HTML 中。
 *
 * 用户症状：渲染器都存在（donut/timeline/heatmap/radar/bar），
 * 但实际报告里动态图表几乎从不出现。
 */

/** 模拟 route 层的 candidate 组装（route.ts:254-269） */
function assembleCandidate(raw: unknown) {
  const normalized = normalizeJsonToContract(raw, "renderHtml")
  return {
    topic: "动力电池行业深度研究",
    kpiMetrics: Array.isArray((normalized as { kpiMetrics?: unknown }).kpiMetrics)
      ? (normalized as { kpiMetrics: unknown[] }).kpiMetrics
      : [],
    sections: Array.isArray((normalized as { sections?: unknown }).sections)
      ? (normalized as { sections: unknown[] }).sections
      : [],
    warnings: [],
    ...((normalized as { footnote?: string }).footnote
      ? { footnote: (normalized as { footnote: string }).footnote }
      : {}),
    version: "1.0.0",
    generatedAt: new Date().toISOString(),
  }
}

/** 完整的 5 图表 LLM 输出（理想形态） */
function idealLlmOutput() {
  return {
    topic: "t",
    kpiMetrics: [
      { label: "市场集中度", value: "61.26%", delta: "↑ 新高", sentiment: "positive" },
    ],
    sections: [
      {
        id: "share",
        title: "格局",
        summary: "头部集中",
        bullets: ["宁德 42.33% 领先", "比亚迪 25.7% 次之", "CR5 达 78.4%"],
        chartType: "donut",
        barChart: [
          { label: "宁德时代", value: 42.33, display: "42.33%" },
          { label: "比亚迪", value: 25.7, display: "25.7%" },
          { label: "亿纬锂能", value: 12.1, display: "12.1%" },
        ],
      },
      {
        id: "roadmap",
        title: "时间轴",
        summary: "关键节点",
        bullets: ["欧盟新电池法落地"],
        chartType: "timeline",
        timeline: [
          { date: "2025年6月", title: "欧盟新电池法生效", description: "碳足迹申报成为出口门槛", type: "regulation" },
          { date: "2025年10月", title: "固态电池中试下线", description: "能量密度 400Wh/kg", type: "milestone" },
          { date: "2026年1月", title: "回收白名单扩容", description: "规范渠道", type: "risk" },
          { date: "2026年3月", title: "产能投产", description: "新增 120GWh", type: "default" },
        ],
      },
      {
        id: "matrix",
        title: "能力矩阵",
        summary: "多维对比",
        bullets: ["宁德综合领先"],
        chartType: "heatmap",
        heatmap: {
          columns: ["成本", "性能", "安全"],
          rows: ["宁德", "比亚迪", "亿纬"],
          data: [[80, 90, 70], [85, 75, 80], [70, 65, 60]],
        },
      },
      {
        id: "radar",
        title: "龙头画像",
        summary: "五维评分",
        bullets: ["宁德时代综合最强"],
        chartType: "radar",
        radar: {
          name: "宁德时代",
          axes: [
            { axis: "市占率", value: 95 },
            { axis: "盈利", value: 82 },
            { axis: "技术", value: 88 },
          ],
        },
      },
      {
        id: "bar",
        title: "横向对比",
        summary: "增速对比",
        bullets: ["二线增速更快"],
        chartType: "bar",
        barChart: [
          { label: "宁德", value: 40, display: "40%" },
          { label: "比亚迪", value: 30, display: "30%" },
        ],
      },
    ],
  }
}

describe("图表渲染端到端接缝：normalize → zod → buildHtmlFromSections", () => {
  it("理想输出：5 类图表 DOM 全部出现在最终 HTML 中", () => {
    const candidate = assembleCandidate(idealLlmOutput())
    const validated = RenderHtmlResponseSchema.safeParse(candidate)
    expect(validated.success).toBe(true)
    if (!validated.success) return
    const html = buildHtmlFromSections(
      validated.data.sections,
      validated.data.kpiMetrics,
      validated.data.topic,
    )
    expect(html).toContain("donut-svg")
    expect(html).toContain('class="tl-item"')
    expect(html).toContain("hm-cell")
    expect(html).toContain("radar-svg")
    expect(html).toContain("bar-chart")
  })

  it("H2: timeline 条目 description 超 280 字 → normalize 截断到契约上限，整单保住", () => {
    const raw = idealLlmOutput()
    const sections = (raw as { sections: Array<Record<string, unknown>> }).sections
    ;(sections[1].timeline as Array<Record<string, unknown>>)[0].description =
      "长".repeat(300)
    const candidate = assembleCandidate(raw)
    const validated = RenderHtmlResponseSchema.safeParse(candidate)
    expect(validated.success).toBe(true)
    if (!validated.success) return
    expect(validated.data.sections[1].timeline?.[0].description).toHaveLength(280)
    const html = buildHtmlFromSections(
      validated.data.sections,
      validated.data.kpiMetrics,
      validated.data.topic,
    )
    expect(html).toContain('class="tl-item"')
  })

  it("H3: radar axes 少于 3 个维度 → normalize 丢弃 radar 字段，整单保住不 502", () => {
    const raw = idealLlmOutput()
    const sections = (raw as { sections: Array<Record<string, unknown>> }).sections
    ;(sections[3].radar as Record<string, unknown>).axes = [
      { axis: "市占率", value: 95 },
      { axis: "盈利", value: 82 },
    ]
    const candidate = assembleCandidate(raw)
    const validated = RenderHtmlResponseSchema.safeParse(candidate)
    expect(validated.success).toBe(true)
    if (!validated.success) return
    expect(validated.data.sections[3].radar).toBeUndefined()
  })

  it("H1: heatmap 空矩阵（LLM 输出 {} 形态）→ normalize 丢弃 heatmap 字段，整单保住", () => {
    const raw = idealLlmOutput()
    const sections = (raw as { sections: Array<Record<string, unknown>> }).sections
    sections[2].heatmap = {}
    const candidate = assembleCandidate(raw)
    const validated = RenderHtmlResponseSchema.safeParse(candidate)
    expect(validated.success).toBe(true)
    if (!validated.success) return
    expect(validated.data.sections[2].heatmap).toBeUndefined()
  })

  it("H4: heatmap data 全部是 NaN 字符串 → normalize 清成 [[0,...]] 保留", () => {
    const raw = idealLlmOutput()
    const sections = (raw as { sections: Array<Record<string, unknown>> }).sections
    sections[2].heatmap = {
      columns: ["成本"],
      rows: ["宁德"],
      data: [["abc"]],
    }
    const candidate = assembleCandidate(raw)
    const validated = RenderHtmlResponseSchema.safeParse(candidate)
    expect(validated.success).toBe(true)
    const hm = (validated.success ? validated.data.sections[2].heatmap : null)
    expect(hm?.data[0][0]).toBe(0)
  })

  it("H4b: chartType=timeline 但 timeline 数组为空 → zod 通过但 HTML 无时间轴 DOM", () => {
    const raw = idealLlmOutput()
    const sections = (raw as { sections: Array<Record<string, unknown>> }).sections
    sections[1].timeline = []
    const candidate = assembleCandidate(raw)
    const validated = RenderHtmlResponseSchema.safeParse(candidate)
    expect(validated.success).toBe(true)
    if (!validated.success) return
    const html = buildHtmlFromSections(
      validated.data.sections,
      validated.data.kpiMetrics,
      validated.data.topic,
    )
    expect(html).not.toContain('class="tl-item"')
  })

  it("H2b: barChart 条目 display 缺失 → normalize 用 value 补齐，zod 通过", () => {
    const raw = idealLlmOutput()
    const sections = (raw as { sections: Array<Record<string, unknown>> }).sections
    ;(sections[4].barChart as Array<Record<string, unknown>>)[0] = {
      label: "宁德",
      value: 40,
    }
    const candidate = assembleCandidate(raw)
    const validated = RenderHtmlResponseSchema.safeParse(candidate)
    expect(validated.success).toBe(true)
  })

  it("H2c: kpiMetrics 里 value 是数字 61.26（非字符串）→ normalize 用 asString 转字符串，zod 通过", () => {
    const raw = idealLlmOutput()
    ;((raw as { kpiMetrics: Array<Record<string, unknown>> }).kpiMetrics)[0].value = 61.26
    const candidate = assembleCandidate(raw)
    const validated = RenderHtmlResponseSchema.safeParse(candidate)
    expect(validated.success).toBe(true)
    if (!validated.success) return
    expect(validated.data.kpiMetrics[0].value).toBe("61.26")
  })
})

/** 类型守卫：确保 HtmlSection 类型导入有效（构建端签名未变） */
type _Check = HtmlSection
