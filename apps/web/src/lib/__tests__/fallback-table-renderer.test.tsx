/**
 * FallbackTable 段落级表格兜底渲染器测试
 *
 * 验证：当 remark-gfm 因表格语法破损将表格降级为 <p> 时，
 * p renderer 中的 tryRenderAsTable 能正确检测并解析为表格。
 */

import { describe, it, expect } from "vitest";
import { detectFallbackTable, tryRenderAsTable } from "../../components/common/fallback-table-renderer";
import { renderToStaticMarkup } from "react-dom/server";
import React from "react";

// ============================================================
// 真实场景样本：LLM 输出的破损表格（被 remark-gfm 降级为 <p>）
// ============================================================

// 样本1：完全压缩成单行的表格（GPT 风格）
const COMPRESSED_SINGLE_LINE =
  "| 阶段 | 时间 | 操作 | AI 负责度 | |------|------|------|------| | 3 轮提问 | 2-3 分钟 | 用户回答 | 70% | | 智能体组装 | 30 秒 | 生成配置 | 100% |";

// 样本2：带冒号对齐符的压缩表格（Claude 风格）
const COMPRESSED_WITH_COLONS =
  "| 维度 | creo.ai | Dify | |:---:|:---:|:---:| | 易用性 | 高 | 中 | | 灵活性 | 中 | 高 |";

// 样本3：多行但格式破损（分隔行带冒号，remark-gfm 可能不识别）
const MULTILINE_BROKEN = `| 阶段 | 时间 | 操作 |
|:---:|:---:|:---:|
| 3 轮提问 | 2-3 分钟 | 用户回答 |
| 智能体组装 | 30 秒 | 生成配置 |`;

// 样本4：普通段落（不应被误判为表格）
const NORMAL_PARAGRAPH =
  "这是一段普通文本，包含少量 | 符号，但不是表格。用户阅读时不应被渲染为表格。";

// 样本5：仅含 2 个 | 的文本（不满足最小管道符计数）
const TOO_FEW_PIPES = "a | b | c";

// 样本6：含 | 但无分隔行模式（不应被误判）
const PIPES_NO_SEPARATOR =
  "维度 | 值 | 说明 | 备注 | 备注2 | 备注3 | 备注4 | 备注5 | 备注6";

describe("detectFallbackTable", () => {
  it("样本1：压缩成单行的表格应被检测到", () => {
    const result = detectFallbackTable(COMPRESSED_SINGLE_LINE);
    expect(result).not.toBeNull();
    expect(result!.headers.length).toBeGreaterThanOrEqual(2);
    expect(result!.rows.length).toBeGreaterThanOrEqual(2);
    // 表头应包含"阶段"
    expect(result!.headers.some((h) => h.includes("阶段"))).toBe(true);
  });

  it("样本2：带冒号对齐符的压缩表格应被检测到", () => {
    const result = detectFallbackTable(COMPRESSED_WITH_COLONS);
    expect(result).not.toBeNull();
    expect(result!.headers.length).toBeGreaterThanOrEqual(2);
  });

  it("样本3：多行破损表格应被检测到", () => {
    const result = detectFallbackTable(MULTILINE_BROKEN);
    expect(result).not.toBeNull();
    expect(result!.headers).toEqual(["阶段", "时间", "操作"]);
    expect(result!.rows.length).toBe(2);
  });

  it("样本4：普通段落不应被误判为表格", () => {
    const result = detectFallbackTable(NORMAL_PARAGRAPH);
    expect(result).toBeNull();
  });

  it("样本5：管道符不足不应被误判", () => {
    const result = detectFallbackTable(TOO_FEW_PIPES);
    expect(result).toBeNull();
  });

  it("样本6：有 | 无分隔行不应被误判", () => {
    const result = detectFallbackTable(PIPES_NO_SEPARATOR);
    expect(result).toBeNull();
  });
});

describe("tryRenderAsTable", () => {
  it("表格文本应返回 FallbackTable 元素", () => {
    const element = tryRenderAsTable(COMPRESSED_SINGLE_LINE);
    expect(element).not.toBeNull();
    // 渲染为 HTML 应包含 <table> 标签
    const html = renderToStaticMarkup(React.createElement(() => element as React.ReactElement));
    expect(html).toContain("<table");
    expect(html).toContain("<th");
    expect(html).toContain("<td");
  });

  it("普通文本应返回 null", () => {
    const element = tryRenderAsTable(NORMAL_PARAGRAPH);
    expect(element).toBeNull();
  });

  it("ReactNode 数组（模拟 react-markdown children）应正确提取文本", () => {
    // 模拟 react-markdown 传入的 children 结构
    const children = [
      "| 阶段 | 时间 |",
      " | ",
      "|---|---|",
      " | ",
      "| 提问 | 2 分钟 |",
    ];
    const element = tryRenderAsTable(children);
    // 合并后包含分隔行模式，应被检测到
    expect(element).not.toBeNull();
  });
});

describe("FallbackTable 边界情况", () => {
  it("空字符串应返回 null", () => {
    expect(detectFallbackTable("")).toBeNull();
  });

  it("仅分隔行无数据行不应被检测", () => {
    const onlySeparator = "|---|---|---|";
    expect(detectFallbackTable(onlySeparator)).toBeNull();
  });

  it("表头列数 < 2 不应被检测", () => {
    const singleCol = "| 仅一列 | |---| | 数据 |";
    expect(detectFallbackTable(singleCol)).toBeNull();
  });

  it("列数不一致时应补齐到表头列数", () => {
    const inconsistent = "| A | B | C | |---|---|---| | 1 | 2 |";
    const result = detectFallbackTable(inconsistent);
    expect(result).not.toBeNull();
    if (result) {
      expect(result.headers.length).toBe(3);
      // 数据行应补齐到 3 列
      expect(result.rows[0].length).toBe(3);
    }
  });
});
