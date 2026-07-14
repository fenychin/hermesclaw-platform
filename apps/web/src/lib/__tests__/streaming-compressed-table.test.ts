import { describe, it, expect } from "vitest";
import { reconstructCompressedTable } from "../reconstruct-compressed-table";
import { normalizeMarkdown } from "../normalize-markdown";

// 模拟流式：逐渐追加 token，验证解析行为稳定
describe("流式场景：压缩表格的渐进解析", () => {
  const FULL = "| 平台 | 变现方式 | 特色模式 | 品牌合作倾向 | 抖音 | 电商、直播带货 | 品牌挑战赛、IP联名 | 全景视频广告、品牌效果广告 | YouTube Shorts | 贴片广告分成 | Shorts 广告基金 | 品牌内容合作 |";

  it("流式 0 token（空字符串）：不应触发重建", () => {
    expect(reconstructCompressedTable("")).toBe("");
  });

  it("流式 5 token：不应被识别为表格", () => {
    const partial = FULL.slice(0, 30); // "| 平台 | 变现方式 | 特色模"
    const result = reconstructCompressedTable(partial);
    // 不应被改写为多行表格
    expect(result).toBe(partial);
  });

  it("流式 100 token（11 个 | → 12 单元格 → 4 列 3 行）：完整表格应被重建", () => {
    const partial = FULL.slice(0, 100);
    // 100 token 时已经有 1 表头 + 2 数据行 = 完整表格，应重建
    const result = reconstructCompressedTable(partial);
    const lines = result.split("\n");
    expect(lines.length).toBeGreaterThanOrEqual(3);
  });

  it("流式 30 token（5 个 |）：应保持原文（不构成完整表格）", () => {
    const partial = FULL.slice(0, 30);
    const result = reconstructCompressedTable(partial);
    expect(result).toBe(partial);
  });

  it("流式完成（≥9 个 |）：一次性重建为完整表格", () => {
    const result = reconstructCompressedTable(FULL);
    const lines = result.split("\n");
    // 应被拆为多行
    expect(lines.length).toBeGreaterThanOrEqual(3);
    // 含分隔行
    expect(lines.some((l) => /^\|[\s:|-]+-/.test(l.trim()))).toBe(true);
  });

  it("normalize 全链路：流式完成态应输出标准多行表格", () => {
    const result = normalizeMarkdown(FULL);
    const lines = result.split("\n");
    expect(lines.length).toBeGreaterThanOrEqual(3);
    expect(lines.some((l) => /^\|[\s:|-]+-/.test(l.trim()))).toBe(true);
    // 关键字不丢失
    const allText = lines.join("\n");
    expect(allText).toContain("抖音");
    expect(allText).toContain("YouTube Shorts");
  });

  it("normalize 幂等：对已重建的表格再次调用不应再次改变结构", () => {
    const rebuilt = reconstructCompressedTable(FULL);
    const again = normalizeMarkdown(rebuilt);
    // 再次调用，结构应保持稳定
    const linesAfter = again.split("\n").filter((l) => l.trim().startsWith("|"));
    expect(linesAfter.length).toBeGreaterThanOrEqual(3);
    const allText = linesAfter.join("\n");
    expect(allText).toContain("抖音");
  });
});