/**
 * event-contracts/search.ts v2 契约测试（PR-1 / ResearchReportV2）
 *
 * 覆盖：
 * - RESEARCH_REPORT_V2_VERSION 字面量
 * - ResearchReportBodyV2Schema 合法 fixture
 * - schemaVersion 字面量校验
 * - keyFindings evidenceRefs 强制（fact / inference）
 * - keyFindings 3-5 项上下限
 * - chart labels/series.values 长度对齐 + finite value
 * - comparison rows/columns 对齐
 * - URL 拒绝 javascript: / data: scheme
 * - raw HTML 屏蔽
 * - parseResearchReportV2 入口：合法 / 非法 / 嵌套鲁棒 / 无 marker 返回 null
 * - extractTopLevelJson：嵌套对象/数组/字符串转义
 * - V1 SearchReportBodySchema 持续可用（回归防护）
 */
import { describe, it, expect } from "vitest"
import {
  RESEARCH_REPORT_V2_VERSION,
  ResearchReportBodyV2Schema,
  ResearchReportV2MetadataSchema,
  parseResearchReportV2,
  extractTopLevelJson,
  SearchReportBodySchema,
  SEARCH_REPORT_MARKER_REGEX,
  RESEARCH_REPORT_V2_MARKER_REGEX,
} from "../search"

// === Fixture helpers ===
function makeBaseV2Fixture(): Record<string, unknown> {
  return {
    schemaVersion: RESEARCH_REPORT_V2_VERSION,
    reportId: "rpt_abc_001",
    taskId: "task_xyz",
    workflowRunId: "wfr_qqq",
    traceId: "trace-12345678",
    title: "深度研究：样例标题",
    directAnswer: "一句话结论 — 占位。",
    scope: "覆盖范围 — 占位。",
    confidence: "medium",
    limitations: ["限制 1 — 字数≤500", "限制 2"],
    keyFindings: [
      {
        id: "f1",
        kind: "fact",
        claim: "事实 1 — claim",
        implication: "含义 1",
        confidence: "high",
        evidenceRefs: [
          { evidenceId: "ev1", sourceId: "src1", relevance: 0.9 },
        ],
      },
      {
        id: "f2",
        kind: "inference",
        claim: "推断 1",
        implication: "含义",
        confidence: "medium",
        evidenceRefs: [
          { evidenceId: "ev2", sourceId: "src2", relevance: 0.6 },
        ],
      },
      {
        id: "f3",
        kind: "recommendation",
        claim: "建议 1",
        implication: "含义",
        confidence: "high",
        evidenceRefs: [],
      },
    ],
    sections: [
      {
        id: "s1",
        heading: "章节 1",
        purpose: "目的",
        takeaways: ["要点 1"],
        bodyMarkdown: "正文 markdown",
        evidenceRefs: [],
        defaultExpanded: true,
      },
      {
        id: "s2",
        heading: "章节 2",
        purpose: "目的 2",
        takeaways: ["要点 1", "要点 2"],
        bodyMarkdown: "正文 2",
        evidenceRefs: [],
        defaultExpanded: false,
      },
    ],
    comparisons: [],
    charts: [],
    recommendations: [],
    sources: [
      {
        sourceId: "src1",
        title: "来源 1 标题",
        url: "https://example.com/article-1",
        publisher: "Publisher A",
        publishedAt: "2026-01-01",
        credibility: 0.85,
      },
    ],
    quality: {
      status: "passed",
      score: 0.9,
      issues: [],
    },
    generatedAt: "2026-07-15T00:00:00.000Z",
  }
}

function makeMarker(content: string): string {
  return `<!-- RESEARCH_REPORT_V2: ${content} -->`
}

// === Constant ===
describe("ResearchReportV2 常量", () => {
  it("RESEARCH_REPORT_V2_VERSION = 2.0", () => {
    expect(RESEARCH_REPORT_V2_VERSION).toBe("2.0")
  })
  it("SEARCH_REPORT_MARKER_REGEX 不变（V1 回归）", () => {
    expect(SEARCH_REPORT_MARKER_REGEX.source).toBe(
      "<!--\\s*REPORT_JSON:\\s*(\\{[\\s\\S]*?\\})\\s*-->",
    )
  })
  it("RESEARCH_REPORT_V2_MARKER_REGEX 探针形态", () => {
    expect(RESEARCH_REPORT_V2_MARKER_REGEX.source).toContain(
      "RESEARCH_REPORT_V2",
    )
  })
})

// === extractTopLevelJson ===
describe("extractTopLevelJson — 鲁棒 brace matcher", () => {
  it("提取顶层对象", () => {
    const text = `prefix <!-- x -->{ "a": 1, "b": 2 } suffix`
    const idx = text.indexOf("{")
    expect(extractTopLevelJson(text, idx)).toBe('{ "a": 1, "b": 2 }')
  })
  it("处理嵌套对象", () => {
    const text = '{ "a": { "b": 2, "c": { "d": 3 } }, "e": 4 }'
    expect(extractTopLevelJson(text, 0)).toBe(text)
  })
  it("处理嵌套数组", () => {
    const text = '{ "items": [1, 2, [3, 4]], "n": null }'
    expect(extractTopLevelJson(text, 0)).toBe(text)
  })
  it("字符串内的 { / } / 引号不计入深度", () => {
    const text = `{ "label": "中文含 { 大括号 } 与 \\\" 引号", "ok": true }`
    expect(extractTopLevelJson(text, 0)).toBe(text)
  })
  it("顶层非 { 返回 null", () => {
    expect(extractTopLevelJson("abc def", 0)).toBeNull()
  })
  it("未闭合返回 null", () => {
    expect(extractTopLevelJson('{ "a": 1', 0)).toBeNull()
  })
})

// === V2 schema 正例 ===
describe("ResearchReportBodyV2Schema — 合法 fixture", () => {
  it("完整合法 V2 通过校验", () => {
    const parsed = ResearchReportBodyV2Schema.safeParse(makeBaseV2Fixture())
    expect(parsed.success).toBe(true)
  })
})

// === V2 schema 反例 ===
describe("ResearchReportBodyV2Schema — 校验失败用例", () => {
  it("schemaVersion ≠ 2.0 必须拒绝", () => {
    const f = makeBaseV2Fixture()
    ;(f as Record<string, unknown>).schemaVersion = "2.1"
    expect(ResearchReportBodyV2Schema.safeParse(f).success).toBe(false)
  })

  it("keyFindings 数量越界（2 项）必须拒绝", () => {
    const f = makeBaseV2Fixture()
    f.keyFindings = f.keyFindings.slice(0, 2)
    expect(ResearchReportBodyV2Schema.safeParse(f).success).toBe(false)
  })

  it("keyFindings 数量越界（6 项）必须拒绝", () => {
    const f = makeBaseV2Fixture()
    const extraFinding = {
      id: "fExtra",
      kind: "fact",
      claim: "x",
      implication: "y",
      confidence: "low",
      evidenceRefs: [{ evidenceId: "ev", sourceId: "src", relevance: 0.5 }],
    } as const
    // base fixture 提供 3 项 → 推 3 次变 6 项
    f.keyFindings.push(extraFinding, extraFinding, extraFinding)
    expect(f.keyFindings.length).toBe(6)
    expect(ResearchReportBodyV2Schema.safeParse(f).success).toBe(false)
  })

  it("fact 类型 finding 缺 evidenceRefs 必须拒绝", () => {
    const f = makeBaseV2Fixture()
    const firstFinding = (f.keyFindings as Array<Record<string, unknown>>)[0]!
    firstFinding.evidenceRefs = []
    expect(ResearchReportBodyV2Schema.safeParse(f).success).toBe(false)
  })

  it("inference 类型 finding 缺 evidenceRefs 必须拒绝", () => {
    const f = makeBaseV2Fixture()
    const secondFinding = (f.keyFindings as Array<Record<string, unknown>>)[1]!
    secondFinding.evidenceRefs = []
    expect(ResearchReportBodyV2Schema.safeParse(f).success).toBe(false)
  })

  it("recommendation 类型 finding 允许 evidenceRefs 为空（通过）", () => {
    const f = makeBaseV2Fixture()
    const thirdFinding = (f.keyFindings as Array<Record<string, unknown>>)[2]!
    thirdFinding.evidenceRefs = []
    expect(ResearchReportBodyV2Schema.safeParse(f).success).toBe(true)
  })

  it("source URL javascript: scheme 必须拒绝", () => {
    const f = makeBaseV2Fixture()
    ;(f.sources as Array<Record<string, unknown>>)[0]!.url = "javascript:alert(1)"
    expect(ResearchReportBodyV2Schema.safeParse(f).success).toBe(false)
  })

  it("source URL data: scheme 必须拒绝", () => {
    const f = makeBaseV2Fixture()
    ;(f.sources as Array<Record<string, unknown>>)[0]!.url =
      "data:text/html,<script>alert(1)</script>"
    expect(ResearchReportBodyV2Schema.safeParse(f).success).toBe(false)
  })

  it("section bodyMarkdown 含 <script 必须拒绝", () => {
    const f = makeBaseV2Fixture()
    ;((f.sections as Array<Record<string, unknown>>)[0] as Record<string, unknown>).bodyMarkdown =
      "正文 <script>alert(1)</script>"
    expect(ResearchReportBodyV2Schema.safeParse(f).success).toBe(false)
  })

  it("section bodyMarkdown 含 onerror= 内联事件必须拒绝", () => {
    const f = makeBaseV2Fixture()
    ;((f.sections as Array<Record<string, unknown>>)[0] as Record<string, unknown>).bodyMarkdown =
      "正文 <img src=x onerror=alert(1)>"
    expect(ResearchReportBodyV2Schema.safeParse(f).success).toBe(false)
  })

  it("chart labels 与 series.values 长度不一致必须拒绝", () => {
    const f = makeBaseV2Fixture()
    f.charts = [
      {
        id: "c1",
        type: "bar",
        title: "图表 1",
        questionAnswered: "指标含义",
        metricDefinition: "定义",
        labels: ["Q1", "Q2", "Q3"],
        series: [{ name: "系列 A", values: [1, 2] }],
        sourceRefs: [
          { evidenceId: "ev1", sourceId: "src1", relevance: 0.5 },
        ],
        insight: "解读",
      },
    ]
    expect(ResearchReportBodyV2Schema.safeParse(f).success).toBe(false)
  })

  it("chart values 含 Infinity 必须拒绝", () => {
    const f = makeBaseV2Fixture()
    f.charts = [
      {
        id: "c1",
        type: "line",
        title: "图表",
        questionAnswered: "x",
        metricDefinition: "x",
        labels: ["a", "b"],
        series: [{ name: "S", values: [1, Infinity] }],
        sourceRefs: [
          { evidenceId: "ev1", sourceId: "src1", relevance: 0.5 },
        ],
        insight: "x",
      },
    ]
    expect(ResearchReportBodyV2Schema.safeParse(f).success).toBe(false)
  })

  it("comparison row cell 数 !== columns 数必须拒绝", () => {
    const f = makeBaseV2Fixture()
    f.comparisons = [
      {
        id: "cmp1",
        title: "对比",
        columns: ["A", "B", "C"],
        rows: [["x", "y"]],
        interpretation: "解读",
        evidenceRefs: [],
      },
    ]
    expect(ResearchReportBodyV2Schema.safeParse(f).success).toBe(false)
  })

  it("未知字段（passthrough）必须拒绝", () => {
    const f = makeBaseV2Fixture()
    ;(f as Record<string, unknown>).unknownField = "x"
    expect(ResearchReportBodyV2Schema.safeParse(f).success).toBe(false)
  })
})

// === parseResearchReportV2 ===
describe("parseResearchReportV2", () => {
  it("无 marker → 返回 null", () => {
    expect(parseResearchReportV2("普通文本，没有任何 marker")).toBeNull()
  })

  it("合法 V2 marker → ok=true，解析成功", () => {
    const fixture = makeBaseV2Fixture()
    const content = makeMarker(JSON.stringify(fixture)) + " 后续文字"
    const result = parseResearchReportV2(content)
    expect(result).not.toBeNull()
    expect(result!.ok).toBe(true)
    if (result!.ok) {
      expect(result!.report.schemaVersion).toBe("2.0")
      expect(result!.report.title).toBe(fixture.title)
    }
  })

  it("V2 marker 命中但 JSON 不合法 → ok=false，附 reason + preview", () => {
    // 注意 marker 必须含有闭合顶层 JSON 才能被 extractTopLevelJson 提取；
    // 内部字符串故意 JSON.parse 失败（缺双引号），触发 schema 校验前的 JSON.parse 异常路径
    const content = makeMarker("{ invalid json without quotes }") + " suffix"
    const result = parseResearchReportV2(content)
    expect(result).not.toBeNull()
    expect(result!.ok).toBe(false)
    if (!result!.ok) {
      expect(result!.issues.length).toBeGreaterThan(0)
      // 失败的源头可能是 JSON.parse 或 schema 安全校验 — 任一即可
      expect(
        result!.reason.includes("JSON") ||
          result!.reason.includes("expected") ||
          result!.reason.length > 0,
      ).toBe(true)
    }
  })

  it("V2 marker 命中但顶层 JSON 未闭合 → 返回 null（marker 不应被识别）", () => {
    const content = makeMarker("{ unmatched opening brace, no closing")
    const result = parseResearchReportV2(content)
    // brace matcher 检测到未闭合 → 返回 null（与"无 marker"等价）
    expect(result).toBeNull()
  })

  it("V2 marker 命中但 schema 校验失败 → ok=false（不抛异常）", () => {
    const broken = makeBaseV2Fixture()
    delete (broken as { sources?: unknown }).sources
    const content = makeMarker(JSON.stringify(broken))
    const result = parseResearchReportV2(content)
    expect(result).not.toBeNull()
    expect(result!.ok).toBe(false)
    if (!result!.ok) {
      // 来源最低 1 项 — 缺源应能给出 issues 信息
      expect(result!.issues.some((i) => i.path.includes("sources"))).toBe(true)
    }
  })

  it("嵌套字段（charts / recommendations 的 evidenceRefs）合法通过", () => {
    const fixture = makeBaseV2Fixture()
    fixture.charts = [
      {
        id: "c1",
        type: "bar",
        title: "图表 1",
        questionAnswered: "指标",
        metricDefinition: "定义",
        labels: ["A", "B"],
        series: [{ name: "S1", values: [10, 20] }],
        sourceRefs: [
          { evidenceId: "ev1", sourceId: "src1", relevance: 0.8 },
        ],
        insight: "解读",
      },
    ]
    fixture.recommendations = [
      {
        id: "r1",
        priority: "P0",
        action: "执行 X",
        rationale: "原因",
        expectedImpact: "影响",
        prerequisite: "前置条件",
        confidence: "high",
        evidenceRefs: [
          { evidenceId: "ev1", sourceId: "src1", relevance: 0.7 },
        ],
      },
    ]
    const content = makeMarker(JSON.stringify(fixture))
    const result = parseResearchReportV2(content)
    expect(result?.ok).toBe(true)
  })
})

// === V1 回归 — V2 不能破坏既有契约 ===
describe("V1 回归保护（PR-1 不破坏 SEARCH-P2-#102）", () => {
  it("V1 SearchReportBodySchema 继续可用（合法 V1 通过）", () => {
    const v1Fixture = {
      title: "V1 标题",
      summary: "V1 一句话结论",
      sections: [{ heading: "章节 1", body: "内容" }],
      insights: ["洞见 1", "洞见 2"],
      sources: [
        {
          url: "https://example.com/v1",
          title: "V1 来源",
        },
      ],
    }
    expect(SearchReportBodySchema.safeParse(v1Fixture).success).toBe(true)
  })

  it("V1 SearchReportBodySchema 缺 insights 仍拒绝（行为不变）", () => {
    const v1Broken = {
      title: "V1",
      summary: "x",
      sections: [{ heading: "x", body: "y" }],
      sources: [{ url: "https://e.com", title: "x" }],
    }
    expect(SearchReportBodySchema.safeParse(v1Broken).success).toBe(false)
  })
})

// === Metadata schema ===
describe("ResearchReportV2MetadataSchema（DB 持久化 metadata）", () => {
  it("全字段合法通过", () => {
    const meta = {
      schemaVersion: "2.0",
      workflowRunId: "wfr_x",
      traceId: "trace_x",
      reportRevision: "rev-1",
      promptVersion: "prompt-v3",
      quality: { status: "passed", score: 0.95, issues: [] },
      presentationStatus: "published",
      previousRevisionId: "rpt_prev",
    }
    expect(ResearchReportV2MetadataSchema.safeParse(meta).success).toBe(true)
  })

  it("空对象合法通过", () => {
    expect(ResearchReportV2MetadataSchema.safeParse({}).success).toBe(true)
  })

  it("presentationStatus 非法枚举值必须拒绝", () => {
    expect(
      ResearchReportV2MetadataSchema.safeParse({ presentationStatus: "bogus" })
        .success,
    ).toBe(false)
  })
})
