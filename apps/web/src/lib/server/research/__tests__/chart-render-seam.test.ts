import { describe, it, expect } from "vitest"
import { normalizeJsonToContract } from "../normalize-llm-response"
import { sanitizeLlmWarnings } from "../sanitize-llm-warnings"
import {
  RenderHtmlResponseSchema,
  type HtmlSection,
} from "@orrix/agent-os/event-contracts"
import { buildHtmlFromSections } from "@/lib/server/research/build-html-from-sections"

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

/** 提取单个 panel 片段（section id 边界内），供 section 作用域 DOM 断言（避免跨 section 假匹配） */
function panelSlice(html: string, sectionId: string): string {
  const start = html.indexOf(`id="${sectionId}"`)
  if (start < 0) return ""
  const rest = html.slice(start)
  const nextPanel = rest.slice(1).indexOf('class="panel"')
  return nextPanel < 0 ? rest : rest.slice(0, nextPanel + 1)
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
    expect(html).toContain("donut-svg\" viewBox") // donut-svg" viewBox 只出现在 SVG 标签，CSS 是 .donut-svg
    expect(html).toContain('class="tl-item"')
    expect(html).toContain('class="hm-cell"') // 带 class= 前缀，避开 .hm-cell CSS 规则
    expect(html).toContain("radar-svg\" viewBox") // 同上，区分 CSS 规则与 DOM
    expect(html).toContain('class="bar-chart"')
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

  // ===========================================================================
  // 2026-09-01 第二轮：chartType 声明与图表数据不一致（图表数据存在却永不渲染）
  // ---------------------------------------------------------------------------
  // 症状：LLM 声明 chartType:"bar"（或漏填 → normalize 回退 "bar"）但只提供了
  // timeline/heatmap/radar 数据。buildSectionChart 按 chartType 严格分发，
  // "bar" 分支只认 barChart → 明明存在的图表数据永远不渲染。
  // 修复策略：渲染层自适应——chartType 指向的图表数据缺失时，按
  // timeline > heatmap > radar > barChart 优先级回退到首个有数据的图表。
  // ===========================================================================

  it("M1: chartType=bar 但只有 timeline 数据 → HTML 出现时间轴 DOM（自适应回退）", () => {
    const raw = idealLlmOutput()
    const sections = (raw as { sections: Array<Record<string, unknown>> }).sections
    sections[1].chartType = "bar" // 声明错误：数据是 timeline
    const candidate = assembleCandidate(raw)
    const validated = RenderHtmlResponseSchema.safeParse(candidate)
    expect(validated.success).toBe(true)
    if (!validated.success) return
    const html = buildHtmlFromSections(
      validated.data.sections,
      validated.data.kpiMetrics,
      validated.data.topic,
    )
    expect(html).toContain('class="tl-item"')
  })

  it("M2: chartType 缺失但只有 heatmap 数据 → normalize 数据侧修复为 heatmap，HTML 出现热力图 DOM", () => {
    const raw = idealLlmOutput()
    const sections = (raw as { sections: Array<Record<string, unknown>> }).sections
    delete sections[2].chartType // LLM 漏填 → 2026-09-01 数据侧修复：normalize 直接重置为有数据的类型
    const candidate = assembleCandidate(raw)
    const validated = RenderHtmlResponseSchema.safeParse(candidate)
    expect(validated.success).toBe(true)
    if (!validated.success) return
    // 数据侧修复优于渲染侧猜测：有 heatmap 数据 → chartType 归位为 "heatmap"（不再错标 bar）
    expect(validated.data.sections[2].chartType).toBe("heatmap")
    const html = buildHtmlFromSections(
      validated.data.sections,
      validated.data.kpiMetrics,
      validated.data.topic,
    )
    expect(html).toContain('class="hm-cell"')
  })

  it("M3: chartType=radar 但 radar 数据被丢弃（axes<3）→ 回退渲染 barChart 数据", () => {
    const raw = idealLlmOutput()
    const sections = (raw as { sections: Array<Record<string, unknown>> }).sections
    ;(sections[3].radar as Record<string, unknown>).axes = [
      { axis: "市占率", value: 95 },
      { axis: "盈利", value: 82 },
    ]
    sections[3].barChart = [
      { label: "宁德", value: 40, display: "40%" },
      { label: "比亚迪", value: 30, display: "30%" },
    ]
    const candidate = assembleCandidate(raw)
    const validated = RenderHtmlResponseSchema.safeParse(candidate)
    expect(validated.success).toBe(true)
    if (!validated.success) return
    expect(validated.data.sections[3].radar).toBeUndefined() // radar 被丢弃
    const html = buildHtmlFromSections(
      validated.data.sections,
      validated.data.kpiMetrics,
      validated.data.topic,
    )
    // section 作用域断言：bar-chart 必须出现在 id="radar" 的 panel 内，
    // 否则会被 section[4]（id "bar"）的合法柱状图假匹配污染
    expect(panelSlice(html, "radar")).toContain('class="bar-chart"')
  })

  it("M4: chartType 与数据匹配时行为不变（回归保护：不引入过度回退）", () => {
    const raw = idealLlmOutput()
    const candidate = assembleCandidate(raw)
    const validated = RenderHtmlResponseSchema.safeParse(candidate)
    expect(validated.success).toBe(true)
    if (!validated.success) return
    // 各 section 的 chartType 与数据匹配时仍按声明渲染，不触发回退
    const html = buildHtmlFromSections(
      validated.data.sections,
      validated.data.kpiMetrics,
      validated.data.topic,
    )
    expect(html).toContain("radar-svg\" viewBox")
    expect(html).toContain('class="hm-cell"')
    expect(html).toContain('class="tl-item"')
    expect(html).toContain("donut-svg\" viewBox")
  })

  // ===========================================================================
  // 2026-09-01 第四轮：warnings 装配缺口——job 层从「原始 extracted.json.warnings」
  // 直拼（render-html-job.ts），未经 normalize 清洗。LLM 返回 [123, null, 超长串]
  // 这类元素时，契约 z.array(z.string().max(280)) 直接 fail → 整份报告判
  // 「不符合规范」而渲染失败。normalize 已在数据侧 clip 自己的 warnings，
  // 但 job 装配路径绕过了它，必须在装配侧设防。
  // ===========================================================================

  it("N1: normalize 输出的 warnings 必然合法（元素全为字符串且 ≤280）", () => {
    const raw = idealLlmOutput()
    ;(raw as { warnings: unknown[] }).warnings = [
      "部分数据为估算值",
      123, // 数字元素：契约 z.array(z.string()) 会 fail
      null,
      "x".repeat(999), // 超长元素：契约 max(280) 会 fail
    ]
    const normalized = normalizeJsonToContract(raw, "renderHtml")
    const warnings = (normalized as { warnings?: unknown[] }).warnings ?? []
    expect(warnings.length).toBeGreaterThan(0)
    expect(warnings.every((w) => typeof w === "string" && (w as string).length <= 280)).toBe(true)
  })

  it("N2: job 装配路径（sanitizeLlmWarnings 清洗原始 json.warnings）→ 契约不再 fail", () => {
    // 复刻 render-html-job.ts 的装配方式：warnings 取自原始 extracted.json（未经 normalize 清洗），
    // 但必须经过 job 模块导出的 sanitizeLlmWarnings 清洗
    const raw = idealLlmOutput()
    ;(raw as { warnings: unknown[] }).warnings = [
      "部分数据为估算值",
      123,
      null,
      "x".repeat(999),
    ]
    const sanitized = sanitizeLlmWarnings((raw as { warnings?: unknown }).warnings)
    expect(sanitized).toEqual(["部分数据为估算值", "x".repeat(280)]) // 过滤非字符串 + 截断超长
    const normalized = normalizeJsonToContract(raw, "renderHtml")
    const candidate = {
      topic: "t",
      kpiMetrics: Array.isArray((normalized as { kpiMetrics?: unknown }).kpiMetrics)
        ? (normalized as { kpiMetrics: unknown[] }).kpiMetrics
        : [],
      sections: Array.isArray((normalized as { sections?: unknown }).sections)
        ? (normalized as { sections?: unknown[] }).sections
        : [],
      warnings: sanitized, // ← 装配层清洗后的结果
      version: "1.0.0",
      generatedAt: new Date().toISOString(),
    }
    const validated = RenderHtmlResponseSchema.safeParse(candidate)
    // 修复后：装配层必须清洗 warnings，契约校验通过
    expect(validated.success).toBe(true)
  })
})

/** 类型守卫：确保 HtmlSection 类型导入有效（构建端签名未变） */
type _Check = HtmlSection
