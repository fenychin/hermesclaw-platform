// @vitest-environment node
// 深度研究报告 Markdown 组装（SSE aggregator_done → 对话报告）纯函数测试
import { describe, it, expect } from "vitest";
import { buildDeepResearchReportMarkdown } from "../deep-research-report";

describe("buildDeepResearchReportMarkdown", () => {
  it("组装报告头（主题/来源/耗时）+ 正文 + 参考来源列表", () => {
    const md = buildDeepResearchReportMarkdown("光伏行业", {
      synthesis: "综合结论正文。",
      sourceUrls: ["https://example.com/a", "https://example.com/b"],
      totalDurationMs: 169000,
    });
    expect(md).toContain("# 深度研究报告：光伏行业");
    expect(md).toContain("**研究主题**：光伏行业");
    expect(md).toContain("2 个来源");
    expect(md).toContain("**耗时**：169s");
    expect(md).toContain("综合结论正文。");
    expect(md).toContain("## 参考来源");
    expect(md).toContain("1. [example.com/a](https://example.com/a)");
  });

  it("来源超过 30 个时标注截断；无来源时省略参考来源段", () => {
    const urls = Array.from({ length: 40 }, (_, i) => `https://example.com/${i}`);
    const md = buildDeepResearchReportMarkdown("主题", { synthesis: "正文", sourceUrls: urls });
    expect(md).toContain("…（共 40 个来源，已截断显示前 30 个）");

    const empty = buildDeepResearchReportMarkdown("主题", { synthesis: "正文", sourceUrls: [] });
    expect(empty).not.toContain("## 参考来源");
  });

  it("超长正文被截断且带提示，来源列表保留不丢", () => {
    const md = buildDeepResearchReportMarkdown("主题", {
      synthesis: "很长的正文".repeat(5000),
      sourceUrls: ["https://example.com/a"],
    });
    expect(md).toContain("…（报告正文已截断");
    expect(md).toContain("## 参考来源");
  });
});