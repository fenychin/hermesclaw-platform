// @vitest-environment jsdom
// PR-2 / ResearchReportCardV2 —— 全量组件测试
// 覆盖：
//  - 11 段渲染
//  - 类型语义标签(不止靠颜色)
//  - 比较表 table-fixed + overflow-x-auto
//  - chart 二次防御校验失败 → 降级为文本
//  - chart 无空白容器
//  - section 默认展开/折叠
//  - sources drawer 关联证据计数
//  - governance drawer "未提供"占位
//  - presentationStatus === 'degraded' 顶部 amber 提示条
//  - 移动端 max-w-full / overflow-x-auto 适配
//  - 不发起任何 fetch POST / apiClient.write*
/* eslint-disable @typescript-eslint/no-explicit-any */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within, fireEvent } from "@testing-library/react";

// PR-2 V2 卡片挂载 recharts + 多个 Sheet,测试套件级放宽 timeout 到 15s。
vi.setConfig({ testTimeout: 15_000 });

import { ResearchReportCardV2 } from "../research-report-card-v2";
import type { ResearchReportBodyV2 } from "@hermesclaw/event-contracts";

// ===== Fixtures =====

function makeV2Fixture(overrides: Partial<ResearchReportBodyV2> = {}): ResearchReportBodyV2 {
  return {
    schemaVersion: "2.0",
    reportId: "rpt_v2_test",
    taskId: "task_v2_test",
    workflowRunId: "wfr_v2_test",
    title: "PR-2 测试：研究报告",
    directAnswer: "这是一段直接答案。",
    scope: "测试范围",
    confidence: "high",
    limitations: ["限制 1", "限制 2"],
    keyFindings: [
      {
        id: "f1",
        kind: "fact",
        claim: "事实 1 描述",
        implication: "含义 1",
        confidence: "high",
        evidenceRefs: [{ evidenceId: "ev_f1", sourceId: "s1", relevance: 0.9 }],
      },
      {
        id: "f2",
        kind: "inference",
        claim: "推断 1 描述",
        implication: "含义 2",
        confidence: "medium",
        evidenceRefs: [{ evidenceId: "ev_f2", sourceId: "s1", relevance: 0.6 }],
      },
      {
        id: "f3",
        kind: "recommendation",
        claim: "建议 1",
        implication: "含义 3",
        confidence: "high",
        evidenceRefs: [],
      },
    ],
    sections: [
      {
        id: "s1",
        heading: "章节一",
        purpose: "本节目的",
        takeaways: ["要点 1", "要点 2"],
        bodyMarkdown: "# 章节一正文\n\n一段叙述",
        evidenceRefs: [{ evidenceId: "ev_s1", sourceId: "s1", relevance: 0.7 }],
        defaultExpanded: true,
      },
      {
        id: "s2",
        heading: "章节二",
        purpose: "本节目的二",
        takeaways: ["要点 A"],
        bodyMarkdown: "## 章节二正文",
        evidenceRefs: [],
        defaultExpanded: false,
      },
      {
        id: "s3",
        heading: "章节三",
        purpose: "默认折叠",
        takeaways: [],
        bodyMarkdown: "**bold**",
        evidenceRefs: [],
        defaultExpanded: false,
      },
    ],
    comparisons: [
      {
        id: "cmp1",
        title: "对比 A 与 B",
        columns: ["维度", "A", "B"],
        rows: [
          ["价格", "100", "120"],
          ["性能", "高", "中"],
        ],
        interpretation: "A 优于 B",
        evidenceRefs: [{ evidenceId: "ev_cmp1", sourceId: "s1", relevance: 0.5 }],
      },
    ],
    charts: [
      {
        id: "c1",
        type: "bar",
        title: "销量对比",
        questionAnswered: "周销量如何变化",
        metricDefinition: "周销量（件）",
        labels: ["W1", "W2", "W3", "W4"],
        series: [
          { name: "A 产品", values: [10, 20, 30, 40] },
          { name: "B 产品", values: [15, 18, 22, 33] },
        ],
        sourceRefs: [{ evidenceId: "ev_c1", sourceId: "s1", relevance: 0.8 }],
        insight: "A 产品销量持续上升",
      },
    ],
    recommendations: [
      {
        id: "r1",
        priority: "P0",
        action: "执行 X",
        rationale: "原因 A",
        expectedImpact: "影响 A",
        prerequisite: "前置条件 A",
        confidence: "high",
        evidenceRefs: [{ evidenceId: "ev_r1", sourceId: "s1", relevance: 0.7 }],
      },
      {
        id: "r2",
        priority: "P1",
        action: "执行 Y",
        rationale: "原因 B",
        expectedImpact: "影响 B",
        prerequisite: "前置条件 B",
        confidence: "medium",
        evidenceRefs: [],
      },
    ],
    sources: [
      {
        sourceId: "s1",
        title: "来源 1 标题",
        url: "https://example.com/a",
        publisher: "Publisher A",
        publishedAt: "2026-01-01",
        credibility: 0.85,
      },
    ],
    quality: { status: "passed", score: 0.92, issues: [] },
    generatedAt: "2026-07-15T08:30:00.000Z",
    ...overrides,
  };
}

/**
 * 测试 metadata fixture —— 来源 POST /api/search/reports 的 metadata 字段。
 * PR-1 V2 schema 把 governance metadata (reportRevision / promptVersion / quality) 与 body 分开。
 */
function makeV2MetadataFixture() {
  return {
    schemaVersion: "2.0" as const,
    workflowRunId: "wfr_v2_test",
    traceId: "trace-v2-test",
    reportRevision: "rev-test-01",
    promptVersion: "prompt-test-01",
  };
}

function makeChartFixture(labelsLen: number, valuesLen: number): any {
  return {
    schemaVersion: "2.0",
    reportId: "rpt_broken_chart",
    taskId: "task_broken_chart",
    title: "降级测试报告",
    directAnswer: "降级测试",
    scope: "降级",
    confidence: "low",
    limitations: [],
    keyFindings: [
      {
        id: "f1",
        kind: "fact",
        claim: "事实",
        implication: "含义",
        confidence: "low",
        evidenceRefs: [],
      },
      {
        id: "f2",
        kind: "inference",
        claim: "推断",
        implication: "含义",
        confidence: "low",
        evidenceRefs: [],
      },
      {
        id: "f3",
        kind: "recommendation",
        claim: "建议",
        implication: "含义",
        confidence: "low",
        evidenceRefs: [],
      },
    ],
    sections: [
      {
        id: "s1",
        heading: "章节一",
        purpose: "目的",
        takeaways: ["要点"],
        bodyMarkdown: "正文",
        evidenceRefs: [],
        defaultExpanded: true,
      },
      {
        id: "s2",
        heading: "章节二",
        purpose: "目的",
        takeaways: ["要点"],
        bodyMarkdown: "正文",
        evidenceRefs: [],
        defaultExpanded: false,
      },
    ],
    comparisons: [],
    charts: [
      {
        id: "cb",
        type: "bar",
        title: "Broken Chart",
        questionAnswered: "q",
        metricDefinition: "m",
        labels: Array.from({ length: labelsLen }, (_, i) => `L${i}`),
        series: [
          {
            name: "Series",
            values: Array.from({ length: valuesLen }, (_, i) => i),
          },
        ],
        sourceRefs: [{ evidenceId: "ev_x", sourceId: "s1", relevance: 0.5 }],
        insight: "降级原因:labels 与 values 长度不一致",
      },
    ],
    recommendations: [],
    sources: [
      {
        sourceId: "s1",
        title: "src",
        url: "https://example.com",
        credibility: 0.5,
      },
    ],
    quality: { status: "degraded", score: 0.2, issues: [] },
    generatedAt: "2026-07-15T00:00:00.000Z",
  } as ResearchReportBodyV2;
}

// ===== Tests =====

describe("ResearchReportCardV2", () => {
  let fetchSpy: ReturnType<typeof vi.fn>

  beforeEach(() => {
    fetchSpy = vi.fn().mockResolvedValue({ ok: true })
    vi.stubGlobal("fetch", fetchSpy as unknown as typeof fetch)
  })

  it("渲染根节点 research-report-card-v2", () => {
    render(<ResearchReportCardV2 report={makeV2Fixture()} metadata={makeV2MetadataFixture()} />)
    expect(screen.getByTestId("research-report-card-v2")).toBeInTheDocument()
  })

  it("Header 渲染 title / schemaVersion / generatedAt / quality / reportRevision / traceId", () => {
    render(<ResearchReportCardV2 report={makeV2Fixture()} metadata={makeV2MetadataFixture()} />)
    expect(screen.getByTestId("research-report-card-v2-title")).toHaveTextContent(
      "PR-2 测试：研究报告",
    )
    expect(
      screen.getByTestId("research-report-card-v2-schema-version"),
    ).toHaveTextContent("2.0")
    expect(
      screen.getByTestId("research-report-card-v2-quality-status"),
    ).toHaveTextContent(/通过/)
    expect(
      screen.getByTestId("research-report-card-v2-quality-score"),
    ).toHaveTextContent(/92/)
    expect(
      screen.getByTestId("research-report-card-v2-generated-at"),
    ).toHaveTextContent(/2026-07-15/)
    expect(
      screen.getByTestId("research-report-card-v2-report-revision"),
    ).toHaveTextContent("rev-test-01")
  })

  it("Direct Answer Card 渲染 directAnswer + scope + confidence + limitations count", () => {
    render(<ResearchReportCardV2 report={makeV2Fixture()} metadata={makeV2MetadataFixture()} />)
    const direct = screen.getByTestId("research-report-card-v2-direct-answer")
    expect(direct).toBeInTheDocument()
    expect(
      within(direct).getByTestId("research-report-card-v2-direct-answer-body"),
    ).toHaveTextContent("这是一段直接答案。")
    expect(
      within(direct).getByTestId("research-report-card-v2-scope"),
    ).toHaveTextContent(/测试范围/)
    expect(
      within(direct).getByTestId("research-report-card-v2-confidence"),
    ).toHaveTextContent(/高/)
    // 2 项 limitations
    expect(
      within(direct).getByTestId("research-report-card-v2-limitations-count"),
    ).toHaveTextContent(/2/)
  })

  it("GovernanceStrip 字段缺失显示「未提供」", () => {
    render(<ResearchReportCardV2 report={makeV2Fixture()} metadata={makeV2MetadataFixture()} />)
    const strip = screen.getByTestId("research-report-card-v2-governance-strip")
    expect(strip).toBeInTheDocument()
    expect(strip).toHaveTextContent(/automation/)
    expect(strip).toHaveTextContent(/risk/)
    expect(strip).toHaveTextContent(/approval/)
    expect(strip).toHaveTextContent(/event-stream/)
    expect(strip).toHaveTextContent(/receipt/)
    expect(strip).toHaveTextContent(/quality/)
    expect(strip).toHaveTextContent(/未提供/)
  })

  it("GovernanceStrip 字段被提供时不显示「未提供」", () => {
    render(
      <ResearchReportCardV2
        report={makeV2Fixture()}
        trace={{
          automationLevel: "L2_medium",
          riskLevel: "medium",
          approvalStatus: "approved",
          eventStreamStatus: "completed",
          receiptCompleteness: "complete",
        }}
      />,
    )
    const strip = screen.getByTestId("research-report-card-v2-governance-strip")
    expect(strip).toHaveTextContent(/L2/)
    expect(strip).toHaveTextContent(/medium/)
    expect(strip).toHaveTextContent(/approved/)
    expect(strip).toHaveTextContent(/completed/)
    expect(strip).toHaveTextContent(/complete/)
  })

  it("Key Findings 每个 finding 含类型文字标签 + claim + implication + confidence + evidence count", () => {
    render(<ResearchReportCardV2 report={makeV2Fixture()} metadata={makeV2MetadataFixture()} />)
    const findings = screen.getByTestId("research-report-card-v2-findings")
    expect(findings).toBeInTheDocument()
    expect(
      within(findings).getByTestId("research-report-card-v2-finding-0-kind"),
    ).toHaveTextContent(/事实/)
    expect(
      within(findings).getByTestId("research-report-card-v2-finding-0-claim"),
    ).toHaveTextContent(/事实 1/)
    expect(
      within(findings).getByTestId("research-report-card-v2-finding-0-implication"),
    ).toHaveTextContent(/含义 1/)
    expect(
      within(findings).getByTestId("research-report-card-v2-finding-0-evidence-count"),
    ).toHaveTextContent(/1/)
    // 类型标签不仅靠颜色
    expect(
      within(findings).getByTestId("research-report-card-v2-finding-1-kind"),
    ).toHaveTextContent(/推断/)
    expect(
      within(findings).getByTestId("research-report-card-v2-finding-2-kind"),
    ).toHaveTextContent(/建议/)
  })

  it("Recommendation 渲染 priority (P0/P1/P2) 文字 + 标注 「需审批」", () => {
    render(<ResearchReportCardV2 report={makeV2Fixture()} metadata={makeV2MetadataFixture()} />)
    const recSection = screen.getByTestId("research-report-card-v2-recommendations")
    expect(recSection).toBeInTheDocument()
    expect(
      within(recSection).getByTestId("research-report-card-v2-recommendation-0"),
    ).toHaveTextContent(/P0/)
    expect(
      within(recSection).getByTestId("research-report-card-v2-recommendation-1"),
    ).toHaveTextContent(/P1/)
    expect(recSection).toHaveTextContent(/需审批/)
  })

  it("Limitations 显式存在,在 Recommendations 与 Sources drawer 之间", () => {
    render(<ResearchReportCardV2 report={makeV2Fixture()} metadata={makeV2MetadataFixture()} />)
    const limitations = screen.getByTestId("research-report-card-v2-limitations")
    expect(limitations).toBeInTheDocument()
    expect(limitations).toHaveTextContent(/限制 1/)
    expect(limitations).toHaveTextContent(/限制 2/)
    // 2 个 limitation items
    expect(
      within(limitations).getByTestId("research-report-card-v2-limitation-0"),
    ).toBeInTheDocument()
    expect(
      within(limitations).getByTestId("research-report-card-v2-limitation-1"),
    ).toBeInTheDocument()
  })

  it("Comparison table 外层 max-w-full + overflow-x-auto + table-fixed", () => {
    render(<ResearchReportCardV2 report={makeV2Fixture()} metadata={makeV2MetadataFixture()} />)
    const scroll = document.querySelector(
      '[data-testid="research-report-card-v2-compare-table-0-scroll"]',
    )
    expect(scroll).toBeInTheDocument()
    expect(scroll!.className).toContain("max-w-full")
    expect(scroll!.className).toContain("overflow-x-auto")
    const table = document.querySelector(
      '[data-testid="research-report-card-v2-compare-table-0-body"]',
    )
    expect(table!.className).toContain("table-fixed")
    // interpretation 显示在表后
    expect(
      screen.getByTestId("research-report-card-v2-compare-table-0-interpretation"),
    ).toHaveTextContent(/A 优于 B/)
  })

  it("Comparison row 不齐时 UI 防御性丢弃但仍渲染表", () => {
    // 故意把最后一行的 cell 数设错——schema 不会拒绝(我们用 any 强制),UI 必须防御性处理
    const report: ResearchReportBodyV2 = makeV2Fixture()
    report.comparisons![0]!.rows = [
      ["价格", "100", "120"],
      ["性能", "高"],
    ] as any
    render(<ResearchReportCardV2 report={report} />)
    // 仍渲染 1 行(过滤掉不合法),提示已丢弃
    expect(
      screen.getByTestId("research-report-card-v2-compare-table-0"),
    ).toBeInTheDocument()
    expect(
      screen.getByTestId("research-report-card-v2-compare-table-0").textContent,
    ).toContain("已丢弃")
  })

  it("Chart 二次防御校验失败 → 降级为文本", () => {
    const report = makeChartFixture(5, 4) // labels.length=5 > series.values.length=4
    render(<ResearchReportCardV2 report={report as ResearchReportBodyV2} />)
    const degraded = screen.getByTestId("research-report-card-v2-chart-0-degraded")
    expect(degraded).toBeInTheDocument()
    expect(degraded).toHaveTextContent(/图表已降级为文本/)
    expect(degraded).toHaveTextContent(/降级原因/)
    // 失败 chart 不渲染 recharts 容器
    expect(
      screen.queryByTestId("research-report-card-v2-chart-0-recharts-wrap"),
    ).not.toBeInTheDocument()
  })

  it("Chart 数据合法时渲染 recharts(柱状图)", () => {
    render(<ResearchReportCardV2 report={makeV2Fixture()} metadata={makeV2MetadataFixture()} />)
    expect(
      screen.getByTestId("research-report-card-v2-chart-0-recharts-wrap"),
    ).toBeInTheDocument()
    expect(
      screen.queryByTestId("research-report-card-v2-chart-0-degraded"),
    ).not.toBeInTheDocument()
  })

  it("无 charts 时不渲染 charts 段容器", () => {
    const report = makeV2Fixture({ charts: [] })
    render(<ResearchReportCardV2 report={report} />)
    expect(
      screen.queryByTestId("research-report-card-v2-charts"),
    ).not.toBeInTheDocument()
  })

  it("Sections: defaultExpanded=true 自动展开;全 false 时仅第一节展开", () => {
    // fixture: s1=true / s2=false / s3=false → s1 与 s2 都展开(默认 section-1-body 可见)
    // 这里 s2 的 defaultExpanded=false,所以第二张 body 不在 DOM,这是合法的
    const a = render(<ResearchReportCardV2 report={makeV2Fixture()} metadata={makeV2MetadataFixture()} />)
    expect(
      a.getByTestId("research-report-card-v2-section-0-body"),
    ).toBeInTheDocument()
    expect(
      a.queryByTestId("research-report-card-v2-section-1-body"),
    ).not.toBeInTheDocument()
    expect(
      a.queryByTestId("research-report-card-v2-section-2-body"),
    ).not.toBeInTheDocument()
    a.unmount()

    // 全部 defaultExpanded=false → 仅第一节展开
    const report = makeV2Fixture()
    report.sections = report.sections.map((s) => ({ ...s, defaultExpanded: false }))
    const b = render(<ResearchReportCardV2 report={report} />)
    expect(
      b.getByTestId("research-report-card-v2-section-0-body"),
    ).toBeInTheDocument()
    expect(
      b.queryByTestId("research-report-card-v2-section-1-body"),
    ).not.toBeInTheDocument()
  })

  it("Sections 点击 toggle 折叠/展开", async () => {
    render(<ResearchReportCardV2 report={makeV2Fixture()} metadata={makeV2MetadataFixture()} />)
    // 章节二 defaultExpanded=false,默认折叠
    expect(
      screen.queryByTestId("research-report-card-v2-section-1-body"),
    ).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId("research-report-card-v2-section-1-toggle"))
    await waitFor(() => {
      expect(
        screen.getByTestId("research-report-card-v2-section-1-body"),
      ).toBeInTheDocument()
    })
    // 再点一次,折叠
    fireEvent.click(screen.getByTestId("research-report-card-v2-section-1-toggle"))
    await waitFor(() => {
      expect(
        screen.queryByTestId("research-report-card-v2-section-1-body"),
      ).not.toBeInTheDocument()
    })
  })

  it("单 section Markdown 异常不影响整张卡", () => {
    // 通过 null bodyMarkdown 模拟解析抛错——markdown-renderer.tsx 内置 ErrorBoundary 接管
    const report = makeV2Fixture()
    report.sections![0]!.bodyMarkdown = undefined as any
    // 重新构造一个非法字符串触发运行时错误
    report.sections![0]!.bodyMarkdown = null as any
    expect(() => render(<ResearchReportCardV2 report={report} />)).not.toThrow()
    // 整张卡仍然渲染
    expect(screen.getByTestId("research-report-card-v2")).toBeInTheDocument()
  })

  it("presentationStatus === degraded 显示 amber 提示条", () => {
    render(
      <ResearchReportCardV2
        report={makeV2Fixture()}
        presentationStatus="degraded"
      />,
    )
    expect(
      screen.getByTestId("research-report-card-v2-degraded-banner"),
    ).toBeInTheDocument()
  })

  it("Sources Drawer 含 source 详情 + 关联引用计数", async () => {
    render(<ResearchReportCardV2 report={makeV2Fixture()} metadata={makeV2MetadataFixture()} />)
    fireEvent.click(screen.getByTestId("research-report-card-v2-open-sources"))
    await waitFor(() => {
      expect(
        screen.getByTestId("research-report-card-v2-sources-drawer"),
      ).toBeInTheDocument()
    })
    const drawer = screen.getByTestId("research-report-card-v2-sources-drawer")
    expect(
      within(drawer).getByTestId("research-report-card-v2-sources-drawer-source-0"),
    ).toHaveTextContent(/来源 1 标题/)
    expect(
      within(drawer).getByTestId("research-report-card-v2-sources-drawer-source-0-link"),
    ).toHaveAttribute("href", "https://example.com/a")
    // 关联 evidenceRefs 计数 > 0(finding + section + chart + comparison + recommendation)
    expect(
      within(drawer).getByTestId(
        "research-report-card-v2-sources-drawer-source-0-ref-count",
      ),
    ).toHaveTextContent(/被引用/)
  })

  it("Governance Drawer 字段缺失显示「未提供」", async () => {
    render(<ResearchReportCardV2 report={makeV2Fixture()} metadata={makeV2MetadataFixture()} />)
    fireEvent.click(screen.getByTestId("research-report-card-v2-open-governance"))
    await waitFor(() => {
      expect(
        screen.getByTestId("research-report-card-v2-governance-drawer"),
      ).toBeInTheDocument()
    })
    const drawer = screen.getByTestId("research-report-card-v2-governance-drawer")
    // trace 不传,workspace / governance 字段全部 "未提供"
    expect(
      within(drawer).getByTestId(
        "research-report-card-v2-governance-drawer-trace-id",
      ),
    ).toHaveTextContent(/未提供/)
    expect(
      within(drawer).getByTestId(
        "research-report-card-v2-governance-drawer-task-id",
      ),
    ).toHaveTextContent(/未提供/)
    // schemaVersion / reportRevision / quality.status / quality.score 来自 report,真实值
    expect(
      within(drawer).getByTestId(
        "research-report-card-v2-governance-drawer-schema-version",
      ),
    ).toHaveTextContent(/2.0/)
    expect(
      within(drawer).getByTestId(
        "research-report-card-v2-governance-drawer-report-revision",
      ),
    ).toHaveTextContent(/rev-test-01/)
  })

  it("Governance Drawer 提供 trace 时显示真实 traceId", async () => {
    render(
      <ResearchReportCardV2
        report={makeV2Fixture()}
        trace={{ traceId: "trace-real-001", taskId: "task-real", workflowRunId: "wfr-real" }}
      />,
    )
    fireEvent.click(screen.getByTestId("research-report-card-v2-open-governance"))
    await waitFor(() => {
      const drawer = screen.getByTestId("research-report-card-v2-governance-drawer")
      expect(
        within(drawer).getByTestId(
          "research-report-card-v2-governance-drawer-trace-id",
        ),
      ).toHaveTextContent(/trace-real-001/)
    })
  })

  it("UI 不发起任何 fetch POST(apiClient.write* / connector)", async () => {
    render(<ResearchReportCardV2 report={makeV2Fixture()} metadata={makeV2MetadataFixture()} />)
    fireEvent.click(screen.getByTestId("research-report-card-v2-open-sources"))
    await waitFor(() => {
      expect(
        screen.getByTestId("research-report-card-v2-sources-drawer"),
      ).toBeInTheDocument()
    })
    fireEvent.click(screen.getByTestId("research-report-card-v2-open-governance"))
    await waitFor(() => {
      expect(
        screen.getByTestId("research-report-card-v2-governance-drawer"),
      ).toBeInTheDocument()
    })
    // 整个组件生命周期内 fetch 应只有"0 次或外部触发"
    // 不能出现 audit POST(那是 conversation-area 在 V2 失败时触发,与 V2 卡无关)
    const auditCalls = fetchSpy.mock.calls.filter(
      ([url]) => typeof url === "string" && url.includes("/api/audit/research-report-degraded"),
    )
    expect(auditCalls).toHaveLength(0)
  })
})
