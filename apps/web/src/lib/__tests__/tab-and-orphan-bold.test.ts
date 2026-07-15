/**
 * 模式 J3+K 回归测试：tab 分隔数据行转换 + 单元格内孤立 ** 修复
 *
 * 场景来源：LLM 输出表格时数据行用 tab 分隔而非 |，且单元格内有不配对的 **
 *
 * 红线：必须正确转换为 | 分隔并修复 **，且幂等。
 */

import { describe, it, expect } from "vitest";
import { validateTableIntegrity } from "../markdown-table-repair";
import { normalizeMarkdown } from "../normalize-markdown";
import { repairMarkdownTables } from "../markdown-table-repair";

describe("[长期红线] 模式 J3：tab 分隔数据行转换为 | 分隔", () => {
  it("J3-1：表头+分隔行后的 tab 数据行应被转换为 | 分隔", () => {
    const input = `| 应用 | 场景 | 采纳率 |
| --- | --- | --- |
金融\t投顾\t30%`;
    const result = validateTableIntegrity(input);
    // tab 数据行应被转换为 | 分隔
    expect(result).toContain("| 金融 | 投顾 | 30% |");
  });

  it("J3-2：多个连续 tab 数据行应全部被转换", () => {
    const input = `| A | B |
| --- | --- |
row1a\trow1b
row2a\trow2b
row3a\trow3b`;
    const result = validateTableIntegrity(input);
    expect(result).toContain("| row1a | row1b |");
    expect(result).toContain("| row2a | row2b |");
    expect(result).toContain("| row3a | row3b |");
  });

  it("J3-3：tab 数据行列数不匹配表头时应终止表格", () => {
    const input = `| A | B | C |
| --- | --- | --- |
only\ttwo`;
    const result = validateTableIntegrity(input);
    // 列数不匹配（2≠3），tab 行不应被转换，应作为普通文本
    expect(result).toContain("only\ttwo");
    // 表格应保持完整
    expect(result).toContain("| A | B | C |");
    expect(result).toContain("| --- | --- | --- |");
  });

  it("J3-4：分隔行前无表头时 tab 行不触发转换", () => {
    const input = `普通文本

tab1\ttab2`;
    const result = validateTableIntegrity(input);
    // 不应被转换为表格
    expect(result).toContain("tab1\ttab2");
    expect(result).not.toContain("| tab1 | tab2 |");
  });

  it("J3-5：tab 数据行与 | 数据行混合应正确处理", () => {
    const input = `| A | B |
| --- | --- |
| pipe1 | pipe2 |
tab1\ttab2`;
    const result = validateTableIntegrity(input);
    expect(result).toContain("| pipe1 | pipe2 |");
    expect(result).toContain("| tab1 | tab2 |");
  });
});

describe("[长期红线] 模式 K：单元格内孤立 ** 修复", () => {
  it("K-1：数据行单元格内单个 ** 应被删除", () => {
    const input = `| 技术 | 描述 |
| --- | --- |
| 多模态** | 从纯文本到图文 |`;
    const result = validateTableIntegrity(input);
    // ** 应被删除
    expect(result).toContain("| 多模态 | 从纯文本到图文 |");
    expect(result).not.toContain("多模态**");
  });

  it("K-2：多个单元格内孤立 ** 应全部修复", () => {
    const input = `| A | B |
| --- | --- |
| left** | right** |`;
    const result = validateTableIntegrity(input);
    expect(result).toContain("| left | right |");
    expect(result).not.toContain("left**");
    expect(result).not.toContain("right**");
  });

  it("K-3：配对 ** 不应被修改（幂等）", () => {
    const input = `| A | B |
| --- | --- |
| **bold** | normal |`;
    const result = validateTableIntegrity(input);
    expect(result).toContain("| **bold** | normal |");
  });

  it("K-4：表头单元格内孤立 ** 应被修复", () => {
    const input = `| 技术** | 描述 |
| --- | --- |
| LLM | 大语言模型 |`;
    const result = validateTableIntegrity(input);
    expect(result).toContain("| 技术 | 描述 |");
    expect(result).not.toContain("技术**");
  });

  it("K-5：混合配对和孤立 ** 应仅修复孤立的", () => {
    const input = `| A | B |
| --- | --- |
| **paired** | orphan** |`;
    const result = validateTableIntegrity(input);
    expect(result).toContain("| **paired** | orphan |");
    expect(result).not.toContain("orphan**");
  });
});

describe("[长期红线] J3+K 联合：tab 数据行 + 孤立 **", () => {
  it("JK-1：tab 分隔行含孤立 ** 应同时转换和修复", () => {
    // 先过 normalizeMarkdown（J1+J2 修复分隔行），再过 repairMarkdownTables + validateTableIntegrity
    const raw = `| 技术方向 | 描述 |
| --- | --- |
多模态**\t从纯文本到图文`;
    const normalized = normalizeMarkdown(raw);
    const repaired = repairMarkdownTables(normalized);
    const result = validateTableIntegrity(repaired);
    // tab 行应被转换为 | 分隔
    expect(result).toContain("| 多模态 | 从纯文本到图文 |");
    // ** 应被删除
    expect(result).not.toContain("多模态**");
  });

  it("JK-2：真实样本片段（Section 3 技术方向表）", () => {
    const raw = `| 技术方向 | 过去三年主要进展 | 投资热度 | 代表案例 |
| --- | --- | --- | --- |
多模态大模型**\t从纯文本到图文\t★★★★★\tGPT-5
AI Agent**\t单一聊天机器人\t★★★★★\tCopilot`;
    const normalized = normalizeMarkdown(raw);
    const repaired = repairMarkdownTables(normalized);
    const result = validateTableIntegrity(repaired);
    // 两行 tab 数据行都应被转换
    expect(result).toContain("| 多模态大模型 | 从纯文本到图文 | ★★★★★ | GPT-5 |");
    expect(result).toContain("| AI Agent | 单一聊天机器人 | ★★★★★ | Copilot |");
    // ** 应被删除
    expect(result).not.toContain("多模态大模型**");
    expect(result).not.toContain("AI Agent**");
  });
});
