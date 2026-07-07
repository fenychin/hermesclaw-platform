import { describe, it, expect } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { MarkdownRenderer } from "../markdown-renderer";

// 模拟流式过程中的半成品表格（只有表头+分隔行，数据行还在生成中）
const HALF_TABLE = `## 对比

| 维度 | 抖音 |
|------|------|
| 时间 |`;

// 模拟流式过程中的半成品代码块（```json 已开但未闭合）
const HALF_JSON = `## 配置

\`\`\`json
{
  "name": "agent",
  "skills": [`;

// 模拟流式过程中的半成品加粗
const HALF_BOLD = `## 描述

这是一个**非常重要的**功能，**关键`;

describe("Markdown 流式半成品渲染诊断", () => {
  it("半成品表格（缺数据行）：不应裸露 | 符号或 |---|", async () => {
    const { container } = render(<MarkdownRenderer content={HALF_TABLE} />);

    await waitFor(() => {
      expect(container.querySelector("h2")).not.toBeNull();
    }, { timeout: 5000 });

    // 即使是半成品，react-markdown 仍会渲染表格（容错性好）
    // 关键是不应裸露 ## 或 |---| 在文本节点中
    const text = container.textContent || "";
    expect(text).not.toContain("## ");
    // |---| 应该被解析为分隔行，不应裸露
    expect(text).not.toContain("---");
  });

  it("半成品 JSON 代码块（未闭合）：应作为代码块渲染", async () => {
    const { container } = render(<MarkdownRenderer content={HALF_JSON} />);

    await waitFor(() => {
      expect(container.querySelector("pre")).not.toBeNull();
    }, { timeout: 5000 });

    // 应有代码块（remark 自动闭合未配对围栏）
    expect(container.querySelector("pre")).not.toBeNull();
    // 不应裸露 ```json 在文本节点
    const text = container.textContent || "";
    expect(text).not.toContain("```json");
  });

  it("半成品加粗：不应裸露 ** 符号", async () => {
    const { container } = render(<MarkdownRenderer content={HALF_BOLD} />);

    await waitFor(() => {
      expect(container.querySelector("h2")).not.toBeNull();
    }, { timeout: 5000 });

    const text = container.textContent || "";
    // react-markdown 对未闭合的 ** 会降级为纯文本，可能裸露 **
    // 这是根因之一：流式过程中未闭合语法会裸露符号
    expect(text).not.toContain("## ");
    // 检查是否裸露 **
    const hasBareAsterisk = text.includes("**");
    if (hasBareAsterisk) {
      // 如果裸露了，证明需要在流式过程中做处理
      console.log("[诊断] 半成品加粗裸露了 ** 符号，证明需要流式期间显示纯文本或骨架");
    }
  });
});
