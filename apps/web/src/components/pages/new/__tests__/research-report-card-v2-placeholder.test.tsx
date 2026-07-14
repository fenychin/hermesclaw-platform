// @vitest-environment jsdom
/**
 * ResearchReportCardV2Placeholder 组件测试（PR-1）
 *
 * 覆盖：
 *  - 必备 5 字段全部渲染
 *  - data-testid 命名一致
 *  - 大文本字段不裸露整段 JSON
 *  - 缺 traceId 时显示占位 "(none)"
 */
import { describe, it, expect } from "vitest"
import { render, screen } from "@testing-library/react"

import { ResearchReportCardV2Placeholder } from "../research-report-card-v2-placeholder"
import type { ResearchReportBodyV2 } from "@hermesclaw/event-contracts"

const FIX: ResearchReportBodyV2 = {
  schemaVersion: "2.0",
  reportId: "rpt_test_001",
  taskId: "task_test_001",
  title: "组件测试：V2 占位卡",
  directAnswer: "占位卡的一句话结论 — 测试。",
  scope: "测试范围",
  confidence: "medium",
  limitations: [],
  keyFindings: [
    {
      id: "f1",
      kind: "fact",
      claim: "f1",
      implication: "i1",
      confidence: "high",
      evidenceRefs: [{ evidenceId: "e1", sourceId: "s1", relevance: 0.9 }],
    },
    {
      id: "f2",
      kind: "inference",
      claim: "f2",
      implication: "i2",
      confidence: "medium",
      evidenceRefs: [{ evidenceId: "e2", sourceId: "s2", relevance: 0.6 }],
    },
    {
      id: "f3",
      kind: "recommendation",
      claim: "f3",
      implication: "i3",
      confidence: "high",
      evidenceRefs: [],
    },
  ],
  sections: [
    {
      id: "s1",
      heading: "section 1",
      purpose: "p1",
      takeaways: ["t1"],
      bodyMarkdown: "b1",
      evidenceRefs: [],
      defaultExpanded: true,
    },
    {
      id: "s2",
      heading: "section 2",
      purpose: "p2",
      takeaways: ["t2"],
      bodyMarkdown: "b2",
      evidenceRefs: [],
      defaultExpanded: false,
    },
  ],
  comparisons: [],
  charts: [],
  recommendations: [],
  sources: [
    {
      sourceId: "s1",
      title: "Source 1",
      url: "https://example.com/x",
      credibility: 0.9,
    },
  ],
  quality: { status: "needs-review", score: 0.7, issues: [] },
  generatedAt: "2026-07-15T00:00:00.000Z",
}

describe("ResearchReportCardV2Placeholder", () => {
  it("渲染必备 5 字段且 data-testid 正确", () => {
    render(<ResearchReportCardV2Placeholder report={FIX} traceId="trace-from-prop" />)
    expect(
      screen.getByTestId("research-report-card-v2-placeholder"),
    ).toBeInTheDocument()
    expect(screen.getByTestId("research-report-card-v2-title")).toHaveTextContent(
      "组件测试：V2 占位卡",
    )
    expect(
      screen.getByTestId("research-report-card-v2-schemaVersion"),
    ).toHaveTextContent("2.0")
    expect(
      screen.getByTestId("research-report-card-v2-directAnswer"),
    ).toHaveTextContent("占位卡的一句话结论 — 测试。")
    expect(screen.getByTestId("research-report-card-v2-quality")).toHaveTextContent(
      "needs-review",
    )
    expect(
      screen.getByTestId("research-report-card-v2-trace-id"),
    ).toHaveTextContent("trace-from-prop")
  })

  it("report 内 traceId 优先于缺失 prop", () => {
    render(
      <ResearchReportCardV2Placeholder
        report={{ ...FIX, traceId: "trace-from-report" }}
      />,
    )
    expect(
      screen.getByTestId("research-report-card-v2-trace-id"),
    ).toHaveTextContent("trace-from-report")
  })

  it("traceId 缺省显示 (none)", () => {
    render(<ResearchReportCardV2Placeholder report={FIX} />)
    expect(
      screen.getByTestId("research-report-card-v2-trace-id"),
    ).toHaveTextContent("(none)")
  })

  it("不裸露完整 V2 JSON 给普通用户", () => {
    const { container } = render(
      <ResearchReportCardV2Placeholder report={FIX} traceId="t1" />,
    )
    // DOM 全文不包含 report 的 JSON 序列化形态
    expect(container.textContent).not.toContain('"reportId":"rpt_test_001"')
    expect(container.textContent).not.toContain('"schemaVersion":"2.0"')
    // 但 schemaVersion 字段单独可读（这是规定的 5 字段之一）
    expect(container.textContent).toContain("2.0")
  })
})
