import { describe, it, expect } from "vitest"
import { normalizeJsonToContract } from "../normalize-llm-response"

// ─── clarify ────────────────────────────────────────────────────────

describe("normalizeJsonToContract · clarify", () => {
  it("补全缺失的 multiSelect / options 数量兜底", () => {
    const raw = {
      summary: "测试摘要",
      questions: [
        {
          id: "q1",
          text: "研究范围？",
          options: [{ id: "a", label: "全球" }], // 只有 1 个，需补到 2
        },
        {
          id: "q2",
          text: "时间范围？",
          options: [
            { id: "a", label: "近1年" },
            { id: "b", label: "近3年" },
            { id: "c", label: "近5年" },
            { id: "d", label: "近10年" },
            { id: "e", label: "全部" }, // 5 个，超限截断到 4
          ],
        },
      ],
    }
    const out = normalizeJsonToContract(raw, "clarify")
    // v3.45（2026-08-30）：不足 3 题会补足到 3 个兜底问题
    expect(out.questions?.length).toBeGreaterThanOrEqual(3)
    expect(out.questions[0].options).toHaveLength(2)
    expect(out.questions[0].multiSelect).toBe(false) // 缺省补 false
    expect(out.questions[1].options).toHaveLength(4) // 截断到 4
  })

  it("questions 超 5 个截断到 5", () => {
    const raw = {
      summary: "s",
      questions: Array.from({ length: 8 }, (_, i) => ({
        id: `q${i + 1}`,
        text: `问题 ${i + 1}`,
        options: [
          { id: "a", label: "A" },
          { id: "b", label: "B" },
        ],
      })),
    }
    const out = normalizeJsonToContract(raw, "clarify")
    expect(out.questions).toHaveLength(5)
  })

  it("清掉无 label 的选项", () => {
    const raw = {
      summary: "s",
      questions: [
        {
          id: "q1",
          text: "问题",
          options: [
            { id: "a", label: "" }, // 无 label，应被丢弃
            { id: "b", label: "有效" },
            { id: "c", label: "也有效" },
          ],
        },
      ],
    }
    const out = normalizeJsonToContract(raw, "clarify")
    expect(out.questions[0].options.every((o: { label: string }) => o.label.trim())).toBe(true)
    expect(out.questions[0].options.length).toBeGreaterThanOrEqual(2)
  })

  it("缺 questions 数组时返回空数组（交由 schema 裁决）", () => {
    const out = normalizeJsonToContract({ summary: "s" }, "clarify")
    // v3.45（2026-08-30）：空 questions 会补足到 3 个兜底问题，避免 schema min(3) 失败
    expect(out.questions?.length).toBe(3)
  })
})

// ─── plan ───────────────────────────────────────────────────────────

describe("normalizeJsonToContract · plan", () => {
  it("强转 estimatedDurationSeconds 字符串为数字", () => {
    const raw = { estimatedDurationSeconds: "180", summary: "s", planId: "p1" }
    const out = normalizeJsonToContract(raw, "plan")
    expect(out.estimatedDurationSeconds).toBe(180)
  })

  it("outline 补全 sectionId", () => {
    const raw = {
      summary: "s",
      outline: [{ title: "市场", bullets: ["a", "b"] }],
    }
    const out = normalizeJsonToContract(raw, "plan")
    expect(out.outline[0].sectionId).toBe("s1")
  })

  it("category 归一化到合法枚举", () => {
    const raw = {
      summary: "s",
      candidateSources: [{ url: "https://a.com", title: "t", snippet: "s", category: "bogus" }],
    }
    const out = normalizeJsonToContract(raw, "plan")
    expect(out.candidateSources[0].category).toBe("industry") // 归一化默认值
  })

  it("estimatedDurationSeconds 非法时回退 180", () => {
    const raw = { estimatedDurationSeconds: "abc" }
    const out = normalizeJsonToContract(raw, "plan")
    expect(out.estimatedDurationSeconds).toBe(180)
  })
})

// ─── renderHtml ─────────────────────────────────────────────────────

describe("normalizeJsonToContract · renderHtml", () => {
  it("kpiMetrics 归一化 sentiment 到合法枚举", () => {
    const raw = {
      html: "<p>hi</p>",
      kpiMetrics: [{ label: "A", value: "1", sentiment: "great" }], // 非法 sentiment
    }
    const out = normalizeJsonToContract(raw, "renderHtml")
    expect(out.kpiMetrics[0].sentiment).toBe("neutral")
  })

  it("warnings 强转字符串数组", () => {
    const raw = { html: "<p>x</p>", warnings: ["w1", 123] }
    const out = normalizeJsonToContract(raw, "renderHtml")
    expect(out.warnings).toEqual(["w1", "123"])
  })

  it("非对象输入返回空对象", () => {
    expect(normalizeJsonToContract("str", "clarify")).toEqual({})
    expect(normalizeJsonToContract(null, "plan")).toEqual({})
    expect(normalizeJsonToContract(undefined, "renderHtml")).toEqual({})
  })

  it("chartType 归一化到合法枚举（非法回退 bar）", () => {
    const raw = {
      topic: "t",
      sections: [
        // 2026-09-01 数据侧修复后：合法类型须携带对应数据才能保留（donut 数据源 = barChart）
        { id: "s1", title: "A", bullets: ["a"], chartType: "donut", barChart: [{ label: "x", value: 50 }] },
        { id: "s2", title: "B", bullets: ["b"], chartType: "pie" }, // 非法 → bar
        { id: "s3", title: "C", bullets: ["c"], chartType: "" }, // 空 → bar
      ],
    }
    const out = normalizeJsonToContract(raw, "renderHtml")
    expect(out.sections[0].chartType).toBe("donut")
    expect(out.sections[1].chartType).toBe("bar")
    expect(out.sections[2].chartType).toBe("bar")
  })

  it("statCards 归一化 label/value/delta/sentiment，超 4 个截断", () => {
    const raw = {
      topic: "t",
      sections: [
        {
          id: "s1",
          title: "A",
          bullets: ["a"],
          statCards: [
            { label: "规模", value: "100", delta: "+12%", sentiment: "good" }, // 非法 sentiment
            { label: "份额", value: "45%", delta: "-3%", sentiment: "negative" },
            { label: "增速", value: "8%", sentiment: "neutral" },
            { label: "R&D", value: "20亿", sentiment: "positive" },
            { label: "溢出", value: "99", sentiment: "neutral" }, // 第 5 个 → 截断
          ],
        },
      ],
    }
    const out = normalizeJsonToContract(raw, "renderHtml")
    const cards = out.sections[0].statCards
    expect(cards).toHaveLength(4)
    expect(cards[0].sentiment).toBe("neutral") // 非法 → neutral
    expect(cards[1].delta).toBe("-3%")
    expect(cards[2].delta).toBeUndefined() // 缺 delta 不留字段
  })

  it("footnote 透传，缺失时不留字段", () => {
    const raw = { topic: "t", sections: [], footnote: "数据截至 2026Q2" }
    const out = normalizeJsonToContract(raw, "renderHtml")
    expect(out.footnote).toBe("数据截至 2026Q2")

    const raw2 = { topic: "t", sections: [] }
    expect(normalizeJsonToContract(raw2, "renderHtml").footnote).toBeUndefined()
  })

  it("chartType 识别 timeline/heatmap/radar，非法值回退 bar", () => {
    const raw = {
      topic: "t",
      sections: [
        // 2026-09-01 数据侧修复后：合法类型须携带对应数据才能保留
        { id: "s1", title: "A", bullets: ["a"], chartType: "timeline", timeline: [{ date: "2026-01", title: "事件" }] },
        { id: "s2", title: "B", bullets: ["b"], chartType: "heatmap", heatmap: { columns: ["c1"], rows: ["r1"], data: [[50]] } },
        { id: "s3", title: "C", bullets: ["c"], chartType: "radar", radar: { name: "r", axes: [{ axis: "x", value: 10 }, { axis: "y", value: 20 }, { axis: "z", value: 30 }] } },
        { id: "s4", title: "D", bullets: ["d"], chartType: "scatter" }, // 非法 → bar
      ],
    }
    const out = normalizeJsonToContract(raw, "renderHtml")
    expect(out.sections[0].chartType).toBe("timeline")
    expect(out.sections[1].chartType).toBe("heatmap")
    expect(out.sections[2].chartType).toBe("radar")
    expect(out.sections[3].chartType).toBe("bar")
  })

  it("timeline 归一化 date/title/description/type，type 兜底 default", () => {
    const raw = {
      topic: "t",
      sections: [
        {
          id: "s1",
          title: "A",
          bullets: ["a"],
          chartType: "timeline",
          timeline: [
            { date: "2025-06", title: "法规", description: "出口门槛", type: "regulation" },
            { date: "2025-10", title: "中试", description: "能量密度提升", type: "bogus" }, // 非法 → default
          ],
        },
      ],
    }
    const out = normalizeJsonToContract(raw, "renderHtml")
    const tl = out.sections[0].timeline
    expect(tl).toHaveLength(2)
    expect(tl[0].type).toBe("regulation")
    expect(tl[1].type).toBe("default")
    expect(tl[0].date).toBe("2025-06")
  })

  it("heatmap 归一化值矩阵 0-100，higherIsBetter 缺省 true", () => {
    const raw = {
      topic: "t",
      sections: [
        {
          id: "s1",
          title: "A",
          bullets: ["a"],
          chartType: "heatmap",
          heatmap: {
            columns: ["成本", "性能"],
            rows: ["甲", "乙"],
            data: [[80, 120], ["50", 70]], // 120 钳制 100；"50" 转数字
          },
        },
      ],
    }
    const out = normalizeJsonToContract(raw, "renderHtml")
    const hm = out.sections[0].heatmap
    expect(hm.columns).toEqual(["成本", "性能"])
    expect(hm.rows).toEqual(["甲", "乙"])
    expect(hm.data[0]).toEqual([80, 100])
    expect(hm.data[1]).toEqual([50, 70])
    expect(hm.higherIsBetter).toBe(true)
  })

  it("radar 归一化 axes 0-100；维度 <3 无法成图 → 丢弃该字段（防整单 502）", () => {
    const raw = {
      topic: "t",
      sections: [
        {
          id: "s1",
          title: "A",
          bullets: ["a"],
          chartType: "radar",
          radar: {
            name: "宁德时代",
            axes: [
              { axis: "市占率", value: "95" },
              { axis: "盈利", value: 120 }, // 钳制 100
            ],
          },
        },
        {
          id: "s2",
          title: "B",
          bullets: ["b"],
          chartType: "radar",
          radar: {
            name: "比亚迪",
            axes: [
              { axis: "市占率", value: "80" },
              { axis: "盈利", value: 60 },
              { axis: "研发", value: 150 }, // 钳制 100
            ],
          },
        },
      ],
    }
    const out = normalizeJsonToContract(raw, "renderHtml")
    // s1：仅 2 轴 → 丢弃（HtmlRadarSchema axes.min(3)）
    expect(out.sections[0].radar).toBeUndefined()
    // s2：3 轴 → 保留，值钳制 0-100
    const rd = out.sections[1].radar
    expect(rd.name).toBe("比亚迪")
    expect(rd.axes).toHaveLength(3)
    expect(rd.axes[0]).toEqual({ axis: "市占率", value: 80 })
    expect(rd.axes[2]).toEqual({ axis: "研发", value: 100 })
  })
})

describe("normalizeJsonToContract · LLM 别名字段兼容（2026-08-30 修复）", () => {
  it("DeepSeek 输出 {questionId,question,dimension,optionId,text} → 映射到规范字段", () => {
    // 真实 DeepSeek 复杂 prompt 下的输出结构（含 dimension 冗余字段）
    const raw = {
      questions: [
        {
          questionId: "q1",
          question: "您最关注哪种电池技术路线？",
          dimension: "技术路线",
          options: [
            { optionId: "q1_opt1", text: "磷酸铁锂" },
            { optionId: "q1_opt2", text: "三元锂" },
            { optionId: "q1_opt3", text: "固态电池" },
          ],
        },
        {
          questionId: "q2",
          question: "研究地域范围？",
          options: [
            { optionId: "q2_opt1", text: "中国大陆" },
            { optionId: "q2_opt2", text: "全球" },
          ],
        },
      ],
    }
    const out = normalizeJsonToContract(raw, "clarify")
    // 别名注入：questionId→id, question→text, optionId→id, text→label
    expect(out.questions[0].id).toBe("q1")
    expect(out.questions[0].text).toBe("您最关注哪种电池技术路线？")
    expect(out.questions[0].options[0].id).toBe("q1_opt1")
    expect(out.questions[0].options[0].label).toBe("磷酸铁锂")
    // 2 题 → 补足到 3 题；每题选项 2-4
    expect(out.questions?.length).toBeGreaterThanOrEqual(3)
    expect(out.questions.every((q: { options: unknown[] }) => q.options.length >= 2)).toBe(true)
  })

  it("疑问文本缺失时整题被丢弃，不影响其余", () => {
    const raw = { summary: "s", questions: [
      { id: "q1", question: "有效题", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] },
      { id: "q2", dimension: "无问题文本", options: [{ id: "a", label: "X" }, { id: "b", label: "Y" }] },
    ] }
    const out = normalizeJsonToContract(raw, "clarify")
    // 只剩 1 个有效题 → 补足到 3
    expect(out.questions?.length).toBe(3)
  })
})

describe("normalizeJsonToContract · renderHtml 数据侧 chartType 修复（2026-09-01）", () => {
  it("声明 heatmap 但数据不完整被丢弃 → chartType 重置为有数据的 timeline", () => {
    const raw = {
      topic: "t",
      sections: [
        {
          title: "时间线",
          chartType: "heatmap",
          timeline: [{ date: "2026-01", title: "事件A" }, { date: "2026-02", title: "事件B" }],
          heatmap: { columns: [], rows: [], data: [] }, // 空结构 → 丢弃
        },
      ],
    }
    const out = normalizeJsonToContract(raw, "renderHtml")
    const sec = (out.sections as Array<Record<string, unknown>>)[0]
    expect(sec.chartType).toBe("timeline")
    expect(sec.heatmap).toBeUndefined()
  })

  it("声明 radar 但维度不足被丢弃 → 按优先级回退到 barChart", () => {
    const raw = {
      topic: "t",
      sections: [
        {
          title: "对比",
          chartType: "radar",
          barChart: [{ label: "A", value: 50 }, { label: "B", value: 80 }],
          radar: { name: "r", axes: [{ axis: "x", value: 10 }] }, // <3 维 → 丢弃
        },
      ],
    }
    const out = normalizeJsonToContract(raw, "renderHtml")
    const sec = (out.sections as Array<Record<string, unknown>>)[0]
    expect(sec.chartType).toBe("bar")
    expect(sec.radar).toBeUndefined()
    expect(sec.barChart).toBeDefined()
  })

  it("声明 donut 且 barChart 有数据 → 保持 donut 不被错改", () => {
    const raw = {
      topic: "t",
      sections: [
        { title: "占比", chartType: "donut", barChart: [{ label: "A", value: 60 }, { label: "B", value: 40 }] },
      ],
    }
    const out = normalizeJsonToContract(raw, "renderHtml")
    const sec = (out.sections as Array<Record<string, unknown>>)[0]
    expect(sec.chartType).toBe("donut")
  })

  it("全部图表数据均缺失 → chartType 兜底为 bar（不抛错）", () => {
    const raw = {
      topic: "t",
      sections: [{ title: "纯文本", chartType: "heatmap", bullets: ["要点"] }],
    }
    const out = normalizeJsonToContract(raw, "renderHtml")
    const sec = (out.sections as Array<Record<string, unknown>>)[0]
    expect(sec.chartType).toBe("bar")
  })
})

describe("normalizeJsonToContract · plan 占位来源显式标注（2026-09-01）", () => {
  it("candidateSources 不足 3 个时垫占位，且标题/摘要明确标注非真实来源", () => {
    const raw = {
      summary: "s",
      outline: [{ title: "A" }, { title: "B" }, { title: "C" }],
      candidateSources: [
        { url: "https://real.example.org/a", title: "真实来源", snippet: "x" },
      ],
    }
    const out = normalizeJsonToContract(raw, "plan")
    const sources = out.candidateSources as Array<{ url: string; title: string; snippet: string }>
    expect(sources.length).toBe(3)
    expect(sources[0].title).toBe("真实来源")
    expect(sources[1].title).toContain("占位来源")
    expect(sources[1].snippet).toContain("占位")
    expect(sources[1].url).toBe("https://example.com")
  })
})
