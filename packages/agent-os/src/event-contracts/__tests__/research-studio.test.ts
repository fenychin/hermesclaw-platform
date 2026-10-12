import { describe, it, expect } from "vitest"
import {
  ClarifyRequestSchema,
  ClarifyResponseSchema,
  ClarifyAnswerSchema,
  PlanRequestSchema,
  PlanResponseSchema,
  ResearchStreamEventSchema,
  KpiMetricSchema,
  RenderHtmlRequestSchema,
  RenderHtmlResponseSchema,
  detectUnsafeHtml,
  RESEARCH_STUDIO_VERSION,
  CLARIFY_RESPONSE_VERSION,
  PLAN_RESPONSE_VERSION,
  RESEARCH_STREAM_EVENT_VERSION,
} from "../research-studio"

// ─── Stage 1: Clarify ─────────────────────────────────────────────────

describe("ClarifyRequest", () => {
  it("接受合法 topic", () => {
    const req = ClarifyRequestSchema.parse({
      topic: "2026 中国动力电池行业格局",
    })
    expect(req.topic).toBe("2026 中国动力电池行业格局")
  })

  it("拒绝空 topic", () => {
    expect(ClarifyRequestSchema.safeParse({ topic: "" }).success).toBe(false)
    expect(ClarifyRequestSchema.safeParse({ topic: "   " }).success).toBe(false)
  })

  it("拒绝超长 topic（> 500 字符）", () => {
    expect(ClarifyRequestSchema.safeParse({ topic: "x".repeat(501) }).success).toBe(false)
  })

  it("可选字段 conversationId / industryId / language", () => {
    const req = ClarifyRequestSchema.parse({
      topic: "动力电池",
      conversationId: "conv_1",
      industryId: "foreign-trade",
      language: "zh-CN",
    })
    expect(req.conversationId).toBe("conv_1")
    expect(req.industryId).toBe("foreign-trade")
  })
})

describe("ClarifyResponse", () => {
  const valid = {
    questions: [
      {
        id: "q1",
        text: "主要研究哪个维度？",
        options: [
          { id: "a", label: "市场规模" },
          { id: "b", label: "竞争格局" },
          { id: "c", label: "技术路线" },
        ],
        multiSelect: false,
      },
      {
        id: "q2",
        text: "时间范围？",
        options: [
          { id: "a", label: "近 6 个月" },
          { id: "b", label: "近 1 年" },
        ],
      },
      {
        id: "q3",
        text: "覆盖区域？",
        options: [
          { id: "a", label: "仅中国" },
          { id: "b", label: "全球" },
          { id: "c", label: "中美欧对比" },
        ],
      },
    ],
    summary: "动力电池行业格局研究",
    readyToPlan: false,
    version: CLARIFY_RESPONSE_VERSION,
    generatedAt: "2026-08-29T10:00:00Z",
  }

  it("合法 payload 通过", () => {
    const parsed = ClarifyResponseSchema.parse(valid)
    expect(parsed.questions).toHaveLength(3)
    expect(parsed.readyToPlan).toBe(false)
  })

  it("拒绝 questions 少于 3 个", () => {
    expect(ClarifyResponseSchema.safeParse({
      ...valid,
      questions: valid.questions.slice(0, 2),
    }).success).toBe(false)
  })

  it("拒绝 questions 多于 5 个", () => {
    const tooMany = [
      ...valid.questions,
      { id: "q4", text: "Q4", options: [{ id: "a", label: "A" }] },
      { id: "q5", text: "Q5", options: [{ id: "a", label: "A" }] },
      { id: "q6", text: "Q6", options: [{ id: "a", label: "A" }] },
    ]
    expect(ClarifyResponseSchema.safeParse({ ...valid, questions: tooMany }).success).toBe(false)
  })

  it("拒绝选项 < 2 或 > 4", () => {
    const oneOption = { ...valid, questions: [{ ...valid.questions[0], options: [{ id: "a", label: "Only" }] }] }
    expect(ClarifyResponseSchema.safeParse(oneOption).success).toBe(false)
  })

  it("缺少 version 必填字段被拒", () => {
    const { version: _v, ...noVersion } = valid
    expect(ClarifyResponseSchema.safeParse(noVersion).success).toBe(false)
  })

  it("JSON 序列化 round-trip 一致", () => {
    const restored = ClarifyResponseSchema.parse(JSON.parse(JSON.stringify(valid)))
    expect(restored.summary).toBe(valid.summary)
    expect(restored.questions).toHaveLength(3)
  })
})

describe("ClarifyAnswer", () => {
  it("合法答案通过", () => {
    const ans = ClarifyAnswerSchema.parse({
      questionId: "q1",
      selectedOptionIds: ["a"],
      freeText: "重点关注二三线",
    })
    expect(ans.selectedOptionIds).toEqual(["a"])
    expect(ans.freeText).toBe("重点关注二三线")
  })

  it("多选场景支持多个 optionId", () => {
    const ans = ClarifyAnswerSchema.parse({
      questionId: "q1",
      selectedOptionIds: ["a", "c"],
    })
    expect(ans.selectedOptionIds).toHaveLength(2)
  })

  it("selectedOptionIds 为空被拒", () => {
    expect(ClarifyAnswerSchema.safeParse({
      questionId: "q1",
      selectedOptionIds: [],
    }).success).toBe(false)
  })
})

// ─── Stage 2: Plan ────────────────────────────────────────────────────

describe("PlanRequest", () => {
  it("最小请求（无 answers）", () => {
    const req = PlanRequestSchema.parse({
      topic: "动力电池",
      answers: [],
    })
    expect(req.planMode).toBe("standard")
    expect(req.answers).toEqual([])
  })

  it("详细 planMode", () => {
    const req = PlanRequestSchema.parse({
      topic: "动力电池",
      answers: [{ questionId: "q1", selectedOptionIds: ["a"] }],
      planMode: "detailed",
    })
    expect(req.planMode).toBe("detailed")
  })

  it("非法 planMode 被拒", () => {
    expect(PlanRequestSchema.safeParse({
      topic: "x",
      answers: [],
      planMode: "ultra",
    }).success).toBe(false)
  })
})

describe("PlanResponse", () => {
  const valid = {
    planId: "plan_1",
    summary: "动力电池行业格局 2026 多维分析",
    outline: [
      { sectionId: "s1", title: "市场规模", bullets: ["2025 累计 769.7GWh", "2026 7月单月 218GWh"] },
      { sectionId: "s2", title: "龙头梯队", bullets: ["宁德时代 42.33%", "比亚迪 19.23%"] },
      { sectionId: "s3", title: "技术路线", bullets: ["磷酸铁锂占比 8 成"] },
    ],
    candidateSources: [
      { url: "https://example.com/a", title: "A", snippet: "snippet A", category: "industry" as const },
      { url: "https://example.com/b", title: "B", snippet: "snippet B", category: "official" as const },
      { url: "https://example.com/c", title: "C", snippet: "snippet C", category: "research" as const },
    ],
    estimatedDurationSeconds: 180,
    version: PLAN_RESPONSE_VERSION,
    generatedAt: "2026-08-29T10:00:00Z",
  }

  it("合法 payload 通过", () => {
    const parsed = PlanResponseSchema.parse(valid)
    expect(parsed.outline).toHaveLength(3)
  })

  it("outline 少于 3 被拒", () => {
    expect(PlanResponseSchema.safeParse({
      ...valid,
      outline: valid.outline.slice(0, 2),
    }).success).toBe(false)
  })

  it("candidateSources 至少 3 个", () => {
    expect(PlanResponseSchema.safeParse({
      ...valid,
      candidateSources: valid.candidateSources.slice(0, 2),
    }).success).toBe(false)
  })

  it("estimatedDurationSeconds 范围 [30, 600]", () => {
    expect(PlanResponseSchema.safeParse({ ...valid, estimatedDurationSeconds: 10 }).success).toBe(false)
    expect(PlanResponseSchema.safeParse({ ...valid, estimatedDurationSeconds: 1000 }).success).toBe(false)
  })

  it("非法 source URL 被拒", () => {
    expect(PlanResponseSchema.safeParse({
      ...valid,
      candidateSources: [{ url: "not-a-url", title: "x", snippet: "y", category: "industry" as const }],
    }).success).toBe(false)
  })
})

// ─── Stage 3: SSE Event discriminatedUnion ────────────────────────────

describe("ResearchStreamEvent", () => {
  it("plan_ready 事件解析", () => {
    const ev = ResearchStreamEventSchema.parse({
      event: "plan_ready",
      subQueries: ["市场规模", "竞争格局", "技术路线"],
      timestamp: "2026-08-29T10:00:00Z",
    })
    expect(ev.event).toBe("plan_ready")
    if (ev.event === "plan_ready") {
      expect(ev.subQueries).toHaveLength(3)
    }
  })

  it("source_found 事件解析", () => {
    const ev = ResearchStreamEventSchema.parse({
      event: "source_found",
      url: "https://example.com/article",
      title: "Article Title",
      summary: "Summary text",
      subQuery: "市场规模",
      domain: "example.com",
      timestamp: "2026-08-29T10:00:00Z",
    })
    expect(ev.event).toBe("source_found")
  })

  it("sub_query_done 事件解析", () => {
    const ev = ResearchStreamEventSchema.parse({
      event: "sub_query_done",
      subQuery: "竞争格局",
      sourcesCount: 5,
      durationMs: 12000,
      timestamp: "2026-08-29T10:00:00Z",
    })
    expect(ev.event).toBe("sub_query_done")
  })

  it("aggregator_done 事件解析（带完整 synthesis）", () => {
    const ev = ResearchStreamEventSchema.parse({
      event: "aggregator_done",
      synthesis: "# Report\n\n内容...",
      sourceUrls: ["https://example.com/1", "https://example.com/2"],
      totalDurationMs: 180000,
      mode: "langchain-planner-execution-aggregator",
      degraded: false,
      timestamp: "2026-08-29T10:00:00Z",
    })
    expect(ev.event).toBe("aggregator_done")
  })

  it("done 事件解析", () => {
    const ev = ResearchStreamEventSchema.parse({
      event: "done",
      status: "ok",
      timestamp: "2026-08-29T10:00:00Z",
    })
    expect(ev.event).toBe("done")
  })

  it("error 事件解析", () => {
    const ev = ResearchStreamEventSchema.parse({
      event: "error",
      code: "LLM_UNAVAILABLE",
      message: "DeepSeek API 调用失败",
      nextStep: "请稍后重试",
      timestamp: "2026-08-29T10:00:00Z",
    })
    expect(ev.event).toBe("error")
  })

  it("未知 event 类型被拒", () => {
    expect(ResearchStreamEventSchema.safeParse({
      event: "unknown_event",
      timestamp: "2026-08-29T10:00:00Z",
    }).success).toBe(false)
  })

  it("source_found 缺必填字段被拒", () => {
    expect(ResearchStreamEventSchema.safeParse({
      event: "source_found",
      url: "https://example.com/a",
      // 缺 title / summary / subQuery / domain
      timestamp: "2026-08-29T10:00:00Z",
    }).success).toBe(false)
  })

  it("非法 error code 被拒", () => {
    expect(ResearchStreamEventSchema.safeParse({
      event: "error",
      code: "BOGUS_CODE",
      message: "x",
      timestamp: "2026-08-29T10:00:00Z",
    }).success).toBe(false)
  })

  it("JSON 序列化 round-trip 一致", () => {
    const ev = {
      event: "plan_ready" as const,
      subQueries: ["x", "y"],
      timestamp: "2026-08-29T10:00:00Z",
    }
    const restored = ResearchStreamEventSchema.parse(JSON.parse(JSON.stringify(ev)))
    expect(restored).toEqual(ev)
  })
})

// ─── Stage 4: RenderHtml + KPI ────────────────────────────────────────

describe("KpiMetric", () => {
  it("最少字段", () => {
    const k = KpiMetricSchema.parse({ label: "市场集中度", value: "61.26%" })
    expect(k.sentiment).toBe("neutral")
  })

  it("完整字段", () => {
    const k = KpiMetricSchema.parse({
      label: "LFP 占比",
      value: "81.20%",
      delta: "↑ 创历史新高",
      sentiment: "positive",
    })
    expect(k.sentiment).toBe("positive")
  })

  it("非法 sentiment 被拒", () => {
    expect(KpiMetricSchema.safeParse({
      label: "x",
      value: "y",
      sentiment: "bogus",
    }).success).toBe(false)
  })
})

describe("RenderHtmlRequest", () => {
  it("最小请求", () => {
    const req = RenderHtmlRequestSchema.parse({
      synthesis: "# 报告\n内容...",
      topic: "动力电池",
      sourceUrls: ["https://example.com/1"],
    })
    expect(req.sourceUrls).toHaveLength(1)
  })

  it("拒绝空 synthesis", () => {
    expect(RenderHtmlRequestSchema.safeParse({
      synthesis: "",
      topic: "动力电池",
      sourceUrls: ["https://example.com/1"],
    }).success).toBe(false)
  })

  it("拒绝 sourceUrls > 200", () => {
    const urls = Array.from({ length: 201 }, (_, i) => `https://example.com/${i}`)
    expect(RenderHtmlRequestSchema.safeParse({
      synthesis: "x",
      topic: "y",
      sourceUrls: urls,
    }).success).toBe(false)
  })
})

describe("RenderHtmlResponse", () => {
  it("合法响应（结构化 sections，2026-08-30）", () => {
    const r = RenderHtmlResponseSchema.parse({
      topic: "动力电池行业",
      kpiMetrics: [
        { label: "A", value: "100" },
        { label: "B", value: "200", delta: "+10", sentiment: "positive" },
      ],
      sections: [
        {
          id: "s1",
          title: "行业格局",
          summary: "市场集中度提升",
          bullets: ["宁德时代 42.33%"],
          barChart: [{ label: "宁德时代", value: 42.33, display: "42.33%" }],
          table: [{ headers: ["企业", "占比"], rows: [["宁德时代", "42.33%"]] }],
        },
      ],
      warnings: [],
      version: RESEARCH_STUDIO_VERSION,
      generatedAt: "2026-08-29T10:00:00Z",
    })
    expect(r.kpiMetrics).toHaveLength(2)
    expect(r.sections).toHaveLength(1)
    expect(r.sections[0].id).toBe("s1")
  })

  it("支持 timeline/heatmap/radar 分析图谱（2026-09-01）", () => {
    const r = RenderHtmlResponseSchema.parse({
      topic: "动力电池行业",
      kpiMetrics: [],
      sections: [
        {
          id: "tl",
          title: "时间轴",
          summary: "关键节点",
          chartType: "timeline",
          timeline: [
            { date: "2026年8月18日", title: "欧盟法规落地", description: "碳足迹新规生效", type: "regulation" },
            { date: "2027年1月1日", title: "产能投产", description: "新产线量产" },
          ],
        },
        {
          id: "hm",
          title: "热力图",
          summary: "能力矩阵",
          chartType: "heatmap",
          heatmap: {
            columns: ["成本", "性能", "安全"],
            rows: ["宁德时代", "比亚迪"],
            data: [[80, 70, 90], [60, 88, 75]],
            higherIsBetter: true,
          },
        },
        {
          id: "rd",
          title: "五维雷达",
          summary: "能力画像",
          chartType: "radar",
          radar: {
            name: "宁德时代",
            axes: [{ axis: "市占率", value: 90 }, { axis: "研发", value: 82 }, { axis: "全球化", value: 65 }],
          },
        },
      ],
      warnings: [],
      version: RESEARCH_STUDIO_VERSION,
      generatedAt: "2026-09-01T10:00:00Z",
    })
    expect(r.sections[0].timeline?.[1].type).toBe("default")
    expect(r.sections[1].heatmap?.data[0][0]).toBe(80)
    expect(r.sections[2].radar?.axes).toHaveLength(3)
  })

  it("chartType 缺省为 bar", () => {
    const r = RenderHtmlResponseSchema.parse({
      topic: "x",
      kpiMetrics: [],
      sections: [{ id: "s1", title: "T", summary: "s" }],
      version: RESEARCH_STUDIO_VERSION,
      generatedAt: "2026-09-01T10:00:00Z",
    })
    expect(r.sections[0].chartType).toBe("bar")
  })

  it("非法 radar（超过 8 维）被拒", () => {
    const axes = Array.from({ length: 9 }, (_, i) => ({ axis: `d${i}`, value: 50 }))
    expect(RenderHtmlResponseSchema.safeParse({
      topic: "x",
      kpiMetrics: [],
      sections: [{ id: "s1", title: "T", summary: "s", chartType: "radar", radar: { name: "N", axes } }],
      version: RESEARCH_STUDIO_VERSION,
      generatedAt: "2026-09-01T10:00:00Z",
    }).success).toBe(false)
  })

  it("非法 heatmap（单元格越界 0-100）被拒", () => {
    expect(RenderHtmlResponseSchema.safeParse({
      topic: "x",
      kpiMetrics: [],
      sections: [{ id: "s1", title: "T", summary: "s", chartType: "heatmap", heatmap: { columns: ["a"], rows: ["b"], data: [[101]] } }],
      version: RESEARCH_STUDIO_VERSION,
      generatedAt: "2026-09-01T10:00:00Z",
    }).success).toBe(false)
  })

  it("sections 少于 1 被拒", () => {
    expect(RenderHtmlResponseSchema.safeParse({
      topic: "x",
      kpiMetrics: [],
      sections: [],
      version: RESEARCH_STUDIO_VERSION,
      generatedAt: "2026-08-29T10:00:00Z",
    }).success).toBe(false)
  })

  it("warnings 默认为空数组", () => {
    const r = RenderHtmlResponseSchema.parse({
      topic: "x",
      kpiMetrics: [],
      sections: [{ id: "s1", title: "T", summary: "s" }],
      version: RESEARCH_STUDIO_VERSION,
      generatedAt: "2026-08-29T10:00:00Z",
    })
    expect(r.warnings).toEqual([])
  })
})

// ─── HTML 安全校验（CLAUDE.md §14 红线） ────────────────────────────

describe("detectUnsafeHtml（iframe sandbox 兼容校验）", () => {
  it("纯静态 HTML 安全", () => {
    const html = `
      <html><head><style>body{font-family:sans-serif}</style></head>
      <body>
        <h1>2026 动力电池报告</h1>
        <div class="kpi-card">
          <span class="value">61.26%</span>
          <span class="label">市场集中度</span>
        </div>
        <table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>
      </body></html>
    `
    expect(detectUnsafeHtml(html)).toEqual([])
  })

  it("检测 <script> 标签", () => {
    expect(detectUnsafeHtml('<script>alert(1)</script>')).toContain("<script>")
    expect(detectUnsafeHtml('<SCRIPT type="text/javascript">x</SCRIPT>')).toContain("<script>")
  })

  it("检测 <canvas> 标签", () => {
    expect(detectUnsafeHtml('<canvas id="chart"></canvas>')).toContain("<canvas>")
  })

  it("检测 <iframe> 标签", () => {
    expect(detectUnsafeHtml('<iframe src="evil.com"></iframe>')).toContain("<iframe>")
  })

  it("检测 onclick / onerror / onload 等事件处理器", () => {
    expect(detectUnsafeHtml('<div onclick="x()">a</div>')).toContain("on*= event handler")
    expect(detectUnsafeHtml('<img src=x onerror="alert(1)">')).toContain("on*= event handler")
    expect(detectUnsafeHtml('<body onload="init()">')).toContain("on*= event handler")
  })

  it("同时存在多种违规", () => {
    const violations = detectUnsafeHtml(
      '<script>x</script><canvas></canvas><div onclick="y()">z</div>',
    )
    expect(violations).toContain("<script>")
    expect(violations).toContain("<canvas>")
    expect(violations).toContain("on*= event handler")
  })

  it("data-* 属性（非 on* 前缀）安全", () => {
    expect(detectUnsafeHtml('<div data-value="100">a</div>')).toEqual([])
    expect(detectUnsafeHtml('<div aria-label="x">b</div>')).toEqual([])
  })
})

// ─── 版本兼容性 ──────────────────────────────────────────────────────

describe("契约版本号", () => {
  it("所有版本号均为 semver", () => {
    const versions = [
      RESEARCH_STUDIO_VERSION,
      CLARIFY_RESPONSE_VERSION,
      PLAN_RESPONSE_VERSION,
      RESEARCH_STREAM_EVENT_VERSION,
    ]
    for (const v of versions) {
      expect(v).toMatch(/^\d+\.\d+\.\d+$/)
    }
  })
})
