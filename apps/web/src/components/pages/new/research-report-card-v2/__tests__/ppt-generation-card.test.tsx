// @vitest-environment jsdom
// PptGenerationCard —— 深度研究报告底部「生成演示 PPT」指引卡片组件测试
// 覆盖（2026-11-11 简化版）：
//  - 风格选择不在前端露出（无 ppt-generation-style-* 项）
//  - 默认 10 页；切换 15/20 页后点击「生成 PPT」，回调收到页数正确的指令
//  - 指令固定使用默认风格 Style B（瑞士国际主义），userContent 保持简洁
// [长期红线] 卡片不得回加风格选择 UI（默认 Style B 固化，不在前端露出）。
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import type { ResearchReportBodyV2 } from "@orrix/agent-os/event-contracts";
import { PptGenerationCard } from "../ppt-generation-card";

function makeV2Fixture(): ResearchReportBodyV2 {
  return {
    schemaVersion: "2.0",
    reportId: "rpt_ppt_card",
    taskId: "task_ppt_card",
    workflowRunId: "wfr_ppt_card",
    title: "光伏行业深度报告",
    directAnswer: "结论摘要。",
    scope: "2026 光伏市场",
    confidence: "high",
    limitations: ["局限"],
    keyFindings: [
      {
        id: "f1",
        kind: "fact",
        claim: "装机同比增 40%",
        implication: "需求强",
        confidence: "high",
        evidenceRefs: [{ evidenceId: "e1", sourceId: "s1", relevance: 0.9 }],
      },
      {
        id: "f2",
        kind: "inference",
        claim: "价格回落",
        implication: "利好",
        confidence: "medium",
        evidenceRefs: [{ evidenceId: "e2", sourceId: "s1", relevance: 0.6 }],
      },
      {
        id: "f3",
        kind: "recommendation",
        claim: "扩产",
        implication: "抢占",
        confidence: "high",
        evidenceRefs: [],
      },
    ],
    sections: [
      {
        id: "s1",
        heading: "需求端",
        purpose: "目的",
        takeaways: ["要点"],
        bodyMarkdown: "正文",
        evidenceRefs: [],
        defaultExpanded: true,
      },
      {
        id: "s2",
        heading: "供给端",
        purpose: "目的",
        takeaways: ["要点"],
        bodyMarkdown: "正文",
        evidenceRefs: [],
        defaultExpanded: false,
      },
    ],
    comparisons: [],
    charts: [],
    recommendations: [
      {
        id: "r1",
        priority: "P0",
        action: "锁长单",
        rationale: "对冲",
        expectedImpact: "稳毛利",
        prerequisite: "资金",
        confidence: "high",
        evidenceRefs: [],
      },
    ],
    sources: [
      {
        sourceId: "s1",
        title: "来源",
        url: "https://example.com/1",
        publisher: "Pub",
        publishedAt: "2026-01-01",
        credibility: 0.8,
      },
    ],
    quality: { status: "passed", score: 0.9, issues: [] },
    generatedAt: "2026-09-01T00:00:00.000Z",
  };
}

describe("PptGenerationCard", () => {
  it("风格选择不在前端露出，默认选中 10 页", () => {
    render(<PptGenerationCard report={makeV2Fixture()} onGeneratePpt={vi.fn()} />);
    expect(screen.queryByTestId("ppt-generation-style-A")).toBeNull();
    expect(screen.queryByTestId("ppt-generation-style-B")).toBeNull();
    expect(screen.getByTestId("ppt-generation-pages-10")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("ppt-generation-pages-15")).toHaveAttribute("aria-pressed", "false");
  });

  it("切换 15 页后生成，回调携带默认风格（瑞士国际主义）/页数与自包含指令", () => {
    const onGenerate = vi.fn();
    render(<PptGenerationCard report={makeV2Fixture()} onGeneratePpt={onGenerate} />);

    fireEvent.click(screen.getByTestId("ppt-generation-pages-15"));
    fireEvent.click(screen.getByTestId("ppt-generation-generate"));

    expect(onGenerate).toHaveBeenCalledTimes(1);
    const req = onGenerate.mock.calls[0][0];
    expect(req.pages).toBe(15);
    expect(req.userContent).toContain("光伏行业深度报告");
    expect(req.userContent).toContain("15 页");
    expect(req.userContent).toContain("瑞士国际主义");
    expect(req.systemPrompt).toContain("恰好 15 页");
    expect(req.systemPrompt).toContain("瑞士国际主义");
    expect(req.systemPrompt).toContain("演示文稿生成");
  });

  it("结构化报告路径展示取材副标题", () => {
    render(<PptGenerationCard report={makeV2Fixture()} onGeneratePpt={vi.fn()} />);
    expect(screen.getByTestId("ppt-generation-subtitle").textContent).toContain("光伏行业深度报告");
  });

  it("纯文本来源路径（旧版 Markdown 报告）同样可用并内嵌正文", () => {
    const onGenerate = vi.fn();
    const content = "# 深度研究报告：外贸电商\n\n正文内容片段\n\n## 参考来源";
    render(
      <PptGenerationCard sourceContent={content} sourceTitle="外贸电商" onGeneratePpt={onGenerate} />,
    );
    // 副标题取材来源标题
    expect(screen.getByTestId("ppt-generation-subtitle").textContent).toContain("外贸电商");
    fireEvent.click(screen.getByTestId("ppt-generation-pages-20"));
    fireEvent.click(screen.getByTestId("ppt-generation-generate"));
    const req = onGenerate.mock.calls[0][0];
    expect(req.pages).toBe(20);
    expect(req.userContent).toContain("外贸电商");
    // 正文摘录进入 systemPrompt，用户可见的 userContent 保持简洁
    expect(req.userContent).not.toContain("正文内容片段");
    expect(req.systemPrompt).toContain("正文内容片段");
  });
});
