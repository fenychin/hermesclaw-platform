// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { repairMarkdownTables } from "../markdown-table-repair";

describe("repairMarkdownTables", () => {
  it("修复表头行+分隔行+数据行被压缩到一行的破损表格", () => {
    const broken = "| 维度 | 抖音 | | 微信视频号 | TikTok | |------||------| | 时间 | 201.9 | 2013 | 2020.1 | 2017 |";
    const repaired = repairMarkdownTables(broken);

    // 应该拆分为多行
    const lines = repaired.split("\n");
    expect(lines.length).toBeGreaterThan(1);

    // 第一行应该是表头
    expect(lines[0]).toContain("| 维度 | 抖音 |");
    // 第二行应该是分隔行
    expect(lines[1]).toMatch(/\|[\s:|-]*-[\s:|-]*\|/);
    // 后续行应该是数据行
    expect(lines[2]).toContain("| 时间 |");
  });

  it("不误伤合法的表格语法（合法表格本身有换行）", () => {
    const valid = `| header1 | header2 |
|---|---|
| data1 | data2 |
| data3 | data4 |`;
    const repaired = repairMarkdownTables(valid);
    // 合法表格不应被修改
    expect(repaired).toBe(valid);
  });

  it("不修复非表格内容", () => {
    const text = `这是一段普通文本。

包含一些代码：
\`\`\`
const x = | y |;
\`\`\`

- 列表项 1
- 列表项 2`;
    const repaired = repairMarkdownTables(text);
    expect(repaired).toBe(text);
  });

  it("修复多个数据行被压缩的情况", () => {
    // 表头 + 分隔行 + 多个数据行被压缩到一行
    const broken = "| 平台 | 时间 | 日活 | |---|---|---| | 抖音 | 2019 | 7.5亿 | | 快手 | 2013 | 3.8亿 | | 视频号 | 2020 | 5.2亿 |";
    const repaired = repairMarkdownTables(broken);
    const lines = repaired.split("\n");

    // 表头 + 分隔行 + 3 个数据行 = 5 行
    expect(lines.length).toBe(5);
    expect(lines[0]).toContain("| 平台 |");
    expect(lines[1]).toMatch(/\|[\s:|-]*-/);
    expect(lines[2]).toContain("| 抖音 |");
    expect(lines[3]).toContain("| 快手 |");
    expect(lines[4]).toContain("| 视频号 |");
  });

  it("修复用户实际遇到的复杂破损表格", () => {
    // 模拟用户实际遇到的破损内容
    const broken = `## 2. 主流平台基本情况对比

| 维度 | 抖音（国内） | | 微信视频号 | TikTok | YouTube Shorts | Instagramels | |------||------|------------|--------|----------------|------------------| | 时间 | 201.9 | 201（GIF）→ 2013 短视频 | 2020.1 | 2017 国际版 | 2020.9（Beta） | 2019（测试）2020 正式 | | 母公司 | 字节跳动 | 快手科技 | 腾讯 | 字节跳动 | Google（YouTube） | Meta（Instagram） |`;

    const repaired = repairMarkdownTables(broken);

    // 应该拆分出多行
    const lines = repaired.split("\n");
    expect(lines.length).toBeGreaterThan(3);

    // 表头行应该在分隔行之前
    const headerIdx = lines.findIndex((l) => l.includes("| 维度 |"));
    const sepIdx = lines.findIndex((l, i) => i > headerIdx && /\|[\s:|-]*-/.test(l));
    expect(headerIdx).toBeGreaterThanOrEqual(0);
    expect(sepIdx).toBeGreaterThan(headerIdx);

    // 数据行应该在分隔行之后
    const dataIdx = lines.findIndex((l, i) => i > sepIdx && l.includes("| 时间 |"));
    expect(dataIdx).toBeGreaterThan(sepIdx);

    // 后续数据行
    const data2Idx = lines.findIndex((l, i) => i > dataIdx && l.includes("| 母公司 |"));
    expect(data2Idx).toBeGreaterThan(dataIdx);
  });

  it("空字符串和非字符串输入安全处理", () => {
    expect(repairMarkdownTables("")).toBe("");
    // @ts-expect-error 测试非字符串输入
    expect(repairMarkdownTables(null)).toBe(null);
    // @ts-expect-error 测试非字符串输入
    expect(repairMarkdownTables(undefined)).toBe(undefined);
  });

  // ============================================================
  // 长期回归红线测试：真实复现样本
  // ============================================================
  // 历史：2026-07-07 用户实际遇到的乱码，根因是上一轮 normalizeMarkdown/repairMarkdownTables
  //       的 splitDataRows 函数只识别 "| |"（管道+空格+管道）作为数据行边界，
  //       但 LLM 实际输出的是 "||"（两管道紧挨无空格），导致所有数据行被合并为 1 行。
  //       上一轮"5/5 测试通过"但未覆盖此场景，证明测试用例覆盖范围有缺口。
  //
  // 本用例作为长期回归红线：未来任何对 markdown-table-repair.ts / normalize-markdown.ts
  // 的改动，必须先跑通此用例，确保不会再次破坏表格解析。
  //
  // 原 bug 代码位置：splitDataRows() 函数
  //   const parts = after.split('| |');  // ❌ 只识别 | | 不识别 ||
  // 修复后：
  //   const normalized = after.replace(/\|\|(?!\|)/g, '| |');
  //   const parts = normalized.split('| |');
  // ============================================================
  it("[长期红线] 真实复现样本：|| 紧挨双管道分隔的数据行应正确拆分", () => {
    // 用户提供的真实复现样本（原文逐字摘录，禁止修改）
    const REAL_REPRO_SAMPLE = "| 节点 | 类型 | 说明 | |------|------|------| | 🤖 | **Agent** | 智能体单元：包含 LLM + System Prompt + Skills +CP + Memory。双击进入子画布 || 🔧 | ****原子功能：LLM 函数、代码执行、RAG 检索、外部脚本。输入/输出端口 || 🔌 |**MCP| 连接器：HTTP/WebSocket/gRPC 调用，支持 OAuth 与 API Key 配置 || 🧠 |**Memory| 记忆体：短期工作记忆 / 长期向量存储 / 事务日志。可配置召回策略 || 🔀 |flow| 流程控制：顺序/并行/分支/循环/聚合。Orchestrator || 🏗 |Harness| 工程：执行环境（Docker/Sandbox/V8/Wasmer），安全边界策略 || 🎯|**Model|模型引用节点：指定 LLM/VLM 提供商、参数模板。可复用|";

    const repaired = repairMarkdownTables(REAL_REPRO_SAMPLE);
    const lines = repaired.split("\n");

    // 关键断言1：必须拆分为至少 9 行（表头 1 + 分隔行 1 + 7 数据行）
    // 若修复被回退，此处会失败（lines.length === 3，所有数据行被合并为 1 行）
    expect(lines.length).toBeGreaterThanOrEqual(9);

    // 关键断言2：表头行正确
    expect(lines[0]).toContain("节点");
    expect(lines[0]).toContain("类型");
    expect(lines[0]).toContain("说明");

    // 关键断言3：分隔行正确（形如 |------|------|------|）
    expect(lines[1]).toMatch(/^\|[\s:|-]+-[\s:|-|]*$/);

    // 关键断言4：7 个数据行各自独立成行，关键字内容全部存在
    const dataRows = lines.slice(2);
    expect(dataRows.length).toBeGreaterThanOrEqual(7);

    const allDataText = dataRows.join("\n");
    expect(allDataText).toContain("Agent");
    expect(allDataText).toContain("原子功能");
    expect(allDataText).toContain("MCP");
    expect(allDataText).toContain("Memory");
    expect(allDataText).toContain("flow");
    expect(allDataText).toContain("Harness");
    expect(allDataText).toContain("Model");

    // 关键断言5：任何数据行内不得出现 "||" 紧挨双管道（证明已被正确拆分）
    // 若修复被回退，所有数据行合并为 1 行，会包含多个 "||"
    for (const row of dataRows) {
      // 单行内不应有 "||"（除非是单元格内容本身，但本样本单元格内无此模式）
      expect(row).not.toMatch(/\|\|/);
    }

    // 关键断言6：不应裸露 |---| 分隔行模式在数据行中
    for (const row of dataRows) {
      expect(row).not.toMatch(/^\|---/);
    }
  });
});
