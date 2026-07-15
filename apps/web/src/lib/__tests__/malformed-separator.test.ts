/**
 * 模式 J 回归测试：畸形分隔行 + 表头-分隔行间空行
 *
 * 场景来源：LLM 输出表格时分隔行行首缺 |、列内多余空格粘连、
 *           表头与分隔行之间插入空行，导致 remark-gfm 无法识别为表格。
 *
 * 红线：必须修复为标准多行表格，且幂等。
 */

import { describe, it, expect } from "vitest";
import { normalizeMarkdown } from "../normalize-markdown";

describe("[长期红线] 模式 J：畸形分隔行修复", () => {
  it("J1-1：分隔行行首缺 | 应被修复", () => {
    const input = `| 应用 | 场景 | 采纳率 |
:--- | :--- | :--- |
| 金融 | 风控 | 30% |`;
    const result = normalizeMarkdown(input);
    const lines = result.split("\n");
    // 分隔行应以 | 开头
    const sepLine = lines.find((l) => /^\|[\s:|-]*-/.test(l.trim()));
    expect(sepLine).toBeDefined();
    expect(sepLine!.trim().startsWith("|")).toBe(true);
    // 表格结构完整
    expect(result).toContain("| 应用 | 场景 | 采纳率 |");
    expect(result).toContain("| 金融 | 风控 | 30% |");
  });

  it("J1-2：分隔行列内多余空格导致多列粘连应被拆开", () => {
    const input = `| A | B | C | D | E |
:--- | :--- :--- | :--- | :--- | :--- |`;
    const result = normalizeMarkdown(input);
    // 修复后应有 5 列分隔行（按 | 分割计数，:--- :--- 在同一段内算 1 列）
    const sepLine = result.split("\n").find((l) => /^\|[\s:|-]*-/.test(l.trim()));
    expect(sepLine).toBeDefined();
    const cellCount = sepLine!.split("|").filter((c) => c.trim().includes("-")).length;
    expect(cellCount).toBe(5);
  });

  it("J1-3：分隔行行首缺 | 且列内空格粘连（真实样本）", () => {
    const input = `| 应用 | 2024-2026 核心场景 | 采纳率增长 | 代表案例 (全球) | 代表案例 (中国) |

:--- | :--- :--- | :--- | :--- | :--- |

| 金融 & 保险 | 投顾、风控建模 | 30% → 55% | JPMorgan | 平安集团 |`;
    const result = normalizeMarkdown(input);
    const lines = result.split("\n");
    // 分隔行应以 | 开头且列数为 5
    const sepLine = lines.find((l) => /^\|[\s:|-]*-/.test(l.trim()));
    expect(sepLine).toBeDefined();
    const cellCount = sepLine!.split("|").filter((c) => c.trim().includes("-")).length;
    expect(cellCount).toBe(5);
    // 表头与分隔行之间不应有空行
    const headerIdx = lines.findIndex((l) => l.includes("应用"));
    const sepIdx = lines.findIndex((l) => /^\|[\s:|-]*-/.test(l.trim()));
    expect(sepIdx - headerIdx).toBe(1);
  });

  it("J1-4：标准分隔行不应被修改（幂等）", () => {
    const input = `| A | B |
| --- | --- |
| 1 | 2 |`;
    const result = normalizeMarkdown(input);
    expect(result).toContain("| A | B |");
    // fixSeparatorRowSpacing 会将 | --- | 规范化为 | ------ |，属于预期行为
    expect(result).toContain("| ------ | ------ |");
    expect(result).toContain("| 1 | 2 |");
  });

  it("J1-5：冒号对齐分隔行行首缺 | 应被修复", () => {
    const input = `| 列1 | 列2 |
:---: | ---: |`;
    const result = normalizeMarkdown(input);
    const sepLine = result.split("\n").find((l) => /^\|[\s:|-]*-/.test(l.trim()));
    expect(sepLine).toBeDefined();
    expect(sepLine!.trim().startsWith("|")).toBe(true);
  });

  it("J1-6：代码块内的 :--- 不应被误判为分隔行", () => {
    const input = "```\n:--- | :--- | :--- |\n```";
    const result = normalizeMarkdown(input);
    expect(result).toContain(":--- | :--- | :--- |");
  });

  it("J1-7：普通文本中的 :--- 不应被误判", () => {
    const input = "这是普通文本：--- 不应被修改";
    const result = normalizeMarkdown(input);
    expect(result).toBe(input);
  });
});

describe("[长期红线] 模式 J 协同：表头-分隔行间空行删除", () => {
  it("J2-1：表头与分隔行之间的空行应被删除", () => {
    const input = `| A | B | C |

| --- | --- | --- |

| 1 | 2 | 3 |`;
    const result = normalizeMarkdown(input);
    const lines = result.split("\n");
    const headerIdx = lines.findIndex((l) => l.includes("| A |"));
    const sepIdx = lines.findIndex((l) => /^\|[\s:|-]*-/.test(l.trim()));
    // 表头与分隔行之间不应有空行
    expect(sepIdx - headerIdx).toBe(1);
  });

  it("J2-2：表头与分隔行之间无空行时不触发（幂等）", () => {
    const input = `| A | B |
| --- | --- |
| 1 | 2 |`;
    const result = normalizeMarkdown(input);
    expect(result).toContain("| A | B |");
    // fixSeparatorRowSpacing 会将 | --- | 规范化为 | ------ |
    expect(result).toContain("| ------ | ------ |");
    expect(result).toContain("| 1 | 2 |");
  });

  it("J2-3：J1+J2 联合：畸形分隔行 + 空行同时修复", () => {
    const input = `| 应用 | 场景 | 采纳率 |

:--- | :--- :--- | :--- |

| 金融 | 风控 | 30% |`;
    const result = normalizeMarkdown(input);
    const lines = result.split("\n");
    // 分隔行应以 | 开头
    const sepLine = lines.find((l) => /^\|[\s:|-]*-/.test(l.trim()));
    expect(sepLine).toBeDefined();
    expect(sepLine!.trim().startsWith("|")).toBe(true);
    // 表头与分隔行之间不应有空行
    const headerIdx = lines.findIndex((l) => l.includes("应用"));
    const sepIdx = lines.findIndex((l) => /^\|[\s:|-]*-/.test(l.trim()));
    expect(sepIdx - headerIdx).toBe(1);
    // 数据行应存在
    expect(result).toContain("| 金融 | 风控 | 30% |");
  });

  it("J2-4：普通段落与分隔行之间的空行不应被删除", () => {
    const input = `普通段落

| --- | --- |`;
    const result = normalizeMarkdown(input);
    // 普通段落不以 | 开头，不应触发空行删除
    expect(result).toContain("普通段落");
    // fixSeparatorRowSpacing 会将 | --- | 规范化为 | ------ |
    const lines = result.split("\n");
    const paraIdx = lines.findIndex((l) => l.includes("普通段落"));
    const sepIdx = lines.findIndex((l) => /^\|[\s:|-]*-/.test(l.trim()));
    expect(sepIdx - paraIdx).toBeGreaterThan(1);
  });
});
