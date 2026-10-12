// @vitest-environment node
// PPT 生成预设与指令构建器 —— 纯函数单元测试
// 覆盖：
//  - 预设/页数/默认值常量完整性
//  - getPptStylePreset 未知 id 回退 Style A
//  - buildReportExcerpt 组装报告关键内容（标题/范围/直接回答/发现/章节/对比/建议/局限）
//  - buildPptGenerationRequest：userContent 内嵌报告标题与摘录；systemPrompt 含
//    页数、所选 Style 约定、"演示文稿生成而非研究/单个 html 代码块"等硬约束
import { describe, it, expect } from "vitest";
import type { ResearchReportBodyV2 } from "@orrix/agent-os/event-contracts";
import {
  getPptStylePreset,
  PPT_DEFAULT_PAGES,
  PPT_DEFAULT_STYLE_ID,
  PPT_PAGE_PRESETS,
  PPT_SKILL_NAME,
  PPT_STYLE_PRESETS,
  buildPptGenerationRequest,
  buildPptGenerationRequestFromContent,
  buildReportExcerpt,
} from "../ppt-generation";

function makeV2Fixture(overrides: Partial<ResearchReportBodyV2> = {}): ResearchReportBodyV2 {
  return {
    schemaVersion: "2.0",
    reportId: "rpt_ppt_test",
    taskId: "task_ppt_test",
    workflowRunId: "wfr_ppt_test",
    title: "PPT 生成测试报告",
    directAnswer: "核心结论：光伏装机高增。",
    scope: "2026 全球光伏市场",
    confidence: "high",
    limitations: ["数据时效至 2026Q2"],
    keyFindings: [
      {
        id: "f1",
        kind: "fact",
        claim: "全球新增装机同比增长 40%",
        implication: "需求强劲",
        confidence: "high",
        evidenceRefs: [{ evidenceId: "e1", sourceId: "s1", relevance: 0.9 }],
      },
      {
        id: "f2",
        kind: "inference",
        claim: "供应链价格有望回落",
        implication: "利好成本",
        confidence: "medium",
        evidenceRefs: [{ evidenceId: "e2", sourceId: "s1", relevance: 0.6 }],
      },
      {
        id: "f3",
        kind: "recommendation",
        claim: "建议扩大组件产能",
        implication: "抢占份额",
        confidence: "high",
        evidenceRefs: [],
      },
    ],
    sections: [
      {
        id: "s1",
        heading: "需求端",
        purpose: "拆解下游需求",
        takeaways: ["中国、印度、欧洲领涨"],
        bodyMarkdown: "# 需求端正文",
        evidenceRefs: [],
        defaultExpanded: true,
      },
      {
        id: "s2",
        heading: "供给端",
        purpose: "拆解产能格局",
        takeaways: ["一体化龙头集中度提升"],
        bodyMarkdown: "## 供给端正文",
        evidenceRefs: [],
        defaultExpanded: false,
      },
    ],
    comparisons: [
      {
        id: "c1",
        title: "组件价格对比",
        columns: ["区域", "2025", "2026"],
        rows: [
          ["中国", "0.85", "0.78"],
          ["欧洲", "0.95", "0.88"],
        ],
        interpretation: "欧洲溢价更高",
        evidenceRefs: [],
      },
    ],
    charts: [],
    recommendations: [
      {
        id: "r1",
        priority: "P0",
        action: "锁定上游硅料长单",
        rationale: "对冲涨价",
        expectedImpact: "稳定毛利率",
        prerequisite: "资金到位",
        confidence: "high",
        evidenceRefs: [],
      },
    ],
    sources: [
      {
        sourceId: "s1",
        title: "来源 1",
        url: "https://example.com/1",
        publisher: "Pub A",
        publishedAt: "2026-06-01",
        credibility: 0.8,
      },
    ],
    quality: { status: "passed", score: 0.9, issues: [] },
    generatedAt: "2026-09-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("PPT 预设常量", () => {
  it("默认风格为 Style A，默认 10 页，技能名为 guizang-ppt-skill", () => {
    expect(PPT_DEFAULT_STYLE_ID).toBe("A");
    expect(PPT_DEFAULT_PAGES).toBe(10);
    expect(PPT_PAGE_PRESETS).toEqual([10, 15, 20]);
    expect(PPT_SKILL_NAME).toBe("guizang-ppt-skill");
  });

  it("至少提供 Style A / Style B 两种预设且 id 唯一", () => {
    const ids = PPT_STYLE_PRESETS.map((s) => s.id);
    expect(ids).toContain("A");
    expect(ids).toContain("B");
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("未知风格 id 回退 Style A", () => {
    expect(getPptStylePreset("C").id).toBe("A");
    expect(getPptStylePreset(undefined).id).toBe("A");
  });
});

describe("buildReportExcerpt", () => {
  it("组装标题/范围/直接回答/核心发现/章节/对比/建议/局限", () => {
    const excerpt = buildReportExcerpt(makeV2Fixture());
    expect(excerpt).toContain("# PPT 生成测试报告");
    expect(excerpt).toContain("2026 全球光伏市场");
    expect(excerpt).toContain("全球新增装机同比增长 40%");
    expect(excerpt).toContain("需求端");
    expect(excerpt).toContain("组件价格对比");
    expect(excerpt).toContain("锁定上游硅料长单");
    expect(excerpt).toContain("数据时效至 2026Q2");
  });
});

describe("buildPptGenerationRequest", () => {
  it("userContent 为简洁指令（标题/页数/风格）；摘录移入 systemPrompt", () => {
    const { userContent, systemPrompt } = buildPptGenerationRequest(makeV2Fixture(), "A", 15);
    expect(userContent).toContain("PPT 生成测试报告");
    expect(userContent).toContain("15 页");
    expect(userContent).toContain("电子杂志 × 电子墨水");
    // 完整摘录不再铺在用户可见的 userContent，而是注入 systemPrompt
    expect(userContent.length).toBeLessThan(500);
    expect(systemPrompt).toContain("全球新增装机同比增长 40%");
  });

  it("systemPrompt 含演示生成硬约束、页数、单 html 代码块与所选 Style 约定", () => {
    const styleB = getPptStylePreset("B");
    const { systemPrompt } = buildPptGenerationRequest(makeV2Fixture(), "B", 20);
    expect(systemPrompt).toContain("演示文稿生成");
    expect(systemPrompt).toContain("不是联网研究任务");
    expect(systemPrompt).toContain("约 20 页");
    expect(systemPrompt).toContain("```html");
    expect(systemPrompt).toContain(`guizang-ppt-skill 的 Style B · 瑞士国际主义`);
    expect(systemPrompt).toContain(styleB.systemDetail.slice(0, 20));
  });

  it("超长摘录被截断且带截断提示，不抛错", () => {
    const report = makeV2Fixture();
    // 人为造一个超长直接答案，触发摘录取 12000 上限
    report.directAnswer = "长内容".repeat(10000);
    const { systemPrompt } = buildPptGenerationRequest(report, "A", 10);
    expect(systemPrompt).toContain("已截断");
  });
});

describe("buildPptGenerationRequestFromContent", () => {
  it("从正文首行解析标题并嵌入正文，systemPrompt 含页数与风格", () => {
    const content = "# 深度研究报告：外贸电商生存法则\n\n正文 1\n\n## 参考来源\n\n1. https://example.com/a";
    const { userContent, systemPrompt } = buildPptGenerationRequestFromContent(content, "B", 15);
    expect(userContent).toContain("外贸电商生存法则");
    expect(userContent).toContain("15 页");
    // 正文摘录进入 systemPrompt（不铺在用户可见消息里）
    expect(systemPrompt).toContain("正文 1");
    expect(systemPrompt).toContain("约 15 页");
    expect(systemPrompt).toContain("瑞士国际主义");
  });

  it("可显式传入标题；空正文回退占位不抛错", () => {
    const { userContent, systemPrompt } = buildPptGenerationRequestFromContent("", "A", 10, "指定标题");
    expect(userContent).toContain("指定标题");
    expect(systemPrompt).toContain("（无可用内容）");
  });
});