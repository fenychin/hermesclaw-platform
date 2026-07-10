// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { repairMarkdownTables, validateTableIntegrity } from "../markdown-table-repair";
import { normalizeMarkdown } from "../normalize-markdown";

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

  // ============================================================
  // 新增回归测试：截图样本 + 多模型变体
  // ============================================================
  // 注意：repairMarkdownTables 是逐行处理函数，职责是修复"已分行但行内有压缩"的表格。
  // 单行压缩表格（整个表格无换行）的拆分由 reconstructCompressedTable 负责（在 normalizeMarkdown 管线中先调用）。
  // 因此本文件的测试用例使用"已分行但行内有压缩"的输入格式。
  // ============================================================

  it("[长期红线] 截图样本：带冒号对齐符 |:---:| 的已分行压缩表格应正确修复", () => {
    // 用户截图样本的"已分行"版本（reconstructCompressedTable 拆分后的中间态）
    // 分隔行使用 |:---:|:---|:---| 格式（带冒号对齐符）
    const SCREENSHOT_SPLIT = [
      "|推荐指数|主题(EN)|策略说明|",
      "|:---:|:---|:---|",
      "|★★★(强烈推荐)|DEWA Listed 5kW & 10kW Iners - Ready Stock in Dubai|直击核心利益。开门见山点出客户最关心的 DEWA 认证和现货优势，专业且高效。|",
      "|★☆☆(推荐)|GreenTech x [Your Company Name]: Local Support, Zero Risks for Your Solar Projects|痛点解决导向。强调本地支持和零风险。|",
      "|★☆☆(备选)|**just Made in China. Made for the Middle East**|观念重塑，引发好奇。通过对比挑战了对中国制造的刻板印象。|",
    ].join("\n");

    const repaired = repairMarkdownTables(SCREENSHOT_SPLIT);
    // 已正确分行的表格应保持幂等
    expect(repaired).toBe(SCREENSHOT_SPLIT);
  });

  it("[长期红线] 模式A：GPT 风格已分行表格（标准分隔行）应保持幂等", () => {
    const GPT_VALID = [
      "| 平台 | 日活 | 母公司 |",
      "|---|---|---|",
      "| 抖音 | 7亿 | 字节 |",
      "| 快手 | 3亿 | 快手科技 |",
      "| 视频号 | 5亿 | 腾讯 |",
    ].join("\n");

    const repaired = repairMarkdownTables(GPT_VALID);
    expect(repaired).toBe(GPT_VALID);
  });

  it("[长期红线] 模式B：Claude 风格已分行表格（带冒号对齐）应保持幂等", () => {
    const CLAUDE_VALID = [
      "| 指标 | Q1 | Q2 | Q3 |",
      "|:---:|:---:|:---:|:---:|",
      "| 营收 | 100万 | 150万 | 200万 |",
      "| 利润 | 20万 | 35万 | 50万 |",
      "| 增长率 | - | 50% | 33% |",
    ].join("\n");

    const repaired = repairMarkdownTables(CLAUDE_VALID);
    expect(repaired).toBe(CLAUDE_VALID);
  });

  it("[长期红线] 模式C：单元格内含加粗/链接的已分行表格应保持幂等", () => {
    const RICH_VALID = [
      "| 功能 | 说明 | 链接 |",
      "|---|---|---|",
      "| **认证** | DEWA 认证通过 | [详情](https://example.com) |",
      "| **库存** | 现货 500 台 | [下单](https://shop.com) |",
    ].join("\n");

    const repaired = repairMarkdownTables(RICH_VALID);
    expect(repaired).toBe(RICH_VALID);
  });

  it("[长期红线] 模式D：混合分隔行格式（部分列带冒号，部分不带）应保持幂等", () => {
    const MIXED_VALID = [
      "| 名称 | 评分 | 备注 |",
      "|:---:|:---|---|",
      "| 产品A | ★★★ | 强烈推荐 |",
      "| 产品B | ★★☆ | 备选 |",
    ].join("\n");

    const repaired = repairMarkdownTables(MIXED_VALID);
    expect(repaired).toBe(MIXED_VALID);
  });

  it("[长期红线] 模式E：超大已分行表格（5列 × 4行）应保持幂等", () => {
    const LARGE_VALID = [
      "| 平台 | 日活 | 母公司 | 上线时间 | 备注 |",
      "|---|---|---|---|---|",
      "| 抖音 | 7亿 | 字节 | 2016 | 短视频龙头 |",
      "| 快手 | 3亿 | 快手科技 | 2013 | 下沉市场 |",
      "| 视频号 | 5亿 | 腾讯 | 2020 | 微信生态 |",
      "| B站 | 3亿 | 哔哩 | 2009 | 年轻人社区 |",
    ].join("\n");

    const repaired = repairMarkdownTables(LARGE_VALID);
    expect(repaired).toBe(LARGE_VALID);
  });

  it("[长期红线] 端到端：normalizeMarkdown 完整管线处理截图样本", () => {
    // 端到端测试：通过 normalizeMarkdown 管线（内部调用 reconstructCompressedTable + repairMarkdownTables）
    // 验证单行压缩表格能被正确拆分和修复
    const SCREENSHOT_SAMPLE =
      "|推荐指数|主题(EN)|策略说明||:---:|:---|:---||★★★(强烈推荐)|DEWA Listed 5kW & 10kW Iners - Ready Stock in Dubai|直击核心利益。开门见山点出客户最关心的 DEWA 认证和现货优势，专业且高效。||★☆☆(推荐)|GreenTech x [Your Company Name]: Local Support, Zero Risks for Your Solar Projects|痛点解决导向。强调本地支持和零风险。||★☆☆(备选)|**just Made in China. Made for the Middle East**|观念重塑，引发好奇。通过对比挑战了对中国制造的刻板印象。|";

    const result = normalizeMarkdown(SCREENSHOT_SAMPLE);
    const lines = result.split("\n");

    // 关键断言：必须拆分为多行
    expect(lines.length).toBeGreaterThanOrEqual(5);

    // 表头行应包含列名
    expect(lines.some((l: string) => l.includes("推荐指数"))).toBe(true);
    expect(lines.some((l: string) => l.includes("主题(EN)"))).toBe(true);

    // 分隔行应为标准格式
    expect(lines.some((l: string) => /^\|[\s:|-]*-[\s:|-|]*$/.test(l.trim()))).toBe(true);

    // 数据行各自独立
    const allText = lines.join("\n");
    expect(allText).toContain("★★★(强烈推荐)");
    expect(allText).toContain("★☆☆(推荐)");
    expect(allText).toContain("★☆☆(备选)");
    expect(allText).toContain("DEWA Listed");
    expect(allText).toContain("GreenTech");
    expect(allText).toContain("Made in China");
  });
});

// ============================================================
// validateTableIntegrity 测试
// ============================================================
describe("validateTableIntegrity", () => {
  it("对正常表格保持幂等", () => {
    const valid = [
      "| 平台 | 日活 | 母公司 |",
      "|---|---|---|",
      "| 抖音 | 7亿 | 字节 |",
      "| 快手 | 3亿 | 快手科技 |",
    ].join("\n");

    const result = validateTableIntegrity(valid);
    expect(result).toBe(valid);
  });

  it("对非表格内容保持幂等", () => {
    const text = "## 标题\n\n这是一段普通文本。\n\n- 列表项1\n- 列表项2\n";
    const result = validateTableIntegrity(text);
    expect(result).toBe(text);
  });

  it("缺少分隔行时自动插入标准分隔行", () => {
    const noSep = [
      "| 平台 | 日活 | 母公司 |",
      "| 抖音 | 7亿 | 字节 |",
      "| 快手 | 3亿 | 快手科技 |",
    ].join("\n");

    const result = validateTableIntegrity(noSep);
    const lines = result.split("\n");

    // 第二行应为分隔行
    expect(lines[1]).toMatch(/^\|[\s:|-]*-[\s:|-|]*$/);
    expect(lines.length).toBe(4); // 表头 + 分隔行 + 2 数据行
  });

  it("数据行列数不足时补空单元格", () => {
    const shortRow = [
      "| 平台 | 日活 | 母公司 |",
      "|---|---|---|",
      "| 抖音 | 7亿 |",
    ].join("\n");

    const result = validateTableIntegrity(shortRow);
    const lines = result.split("\n");

    // 第三行应补空单元格，格式为 "| 抖音 | 7亿 |  |"
    // 用 split('|') 计算段数：首尾空段 + 3 个单元格 = 5 段
    const segments = lines[2].split("|");
    expect(segments.length).toBe(5); // "" + " 抖音 " + " 7亿 " + " " + ""
    expect(lines[2]).toContain("抖音");
    expect(lines[2]).toContain("7亿");
  });

  it("数据行列数过多时截断多余列", () => {
    const extraCol = [
      "| 平台 | 日活 |",
      "|---|---|",
      "| 抖音 | 7亿 | 字节 | 多余列 |",
    ].join("\n");

    const result = validateTableIntegrity(extraCol);
    const lines = result.split("\n");

    // 第三行应截断为 2 列
    const cells = lines[2].split("|").filter(c => c.trim()).length;
    expect(cells).toBe(2);
  });

  it("空输入返回空", () => {
    expect(validateTableIntegrity("")).toBe("");
    expect(validateTableIntegrity(null as any)).toBe(null);
    expect(validateTableIntegrity(undefined as any)).toBe(undefined);
  });
});

// ============================================================
// 截图场景回归测试：表头+分隔行合并 + 空行 + 数据行
// ============================================================
describe("截图场景：表头分隔行合并后跟空行和数据行", () => {
  it("[长期红线] 表头+分隔行合并在一行，空行后跟数据行", () => {
    // 精确复现用户截图中的破损模式
    const input = [
      "|维度|亮点|------|------|",
      "",
      "**核心定位** |AI Super Agent (超级AI智能体) **能处理任何任务。| 差异化能力 | 将用户的最佳工作（工作流、策略、经验）转化为 Agent Apps，这些应用可以 全天候自主运行（24/7）|",
    ].join("\n");

    const result = repairMarkdownTables(input);
    const lines = result.split("\n");

    // repairMarkdownTables 拆分表头+分隔行，数据行保留在原位（空行后）
    expect(lines[0]).toBe("|维度|亮点|");
    expect(lines[1]).toMatch(/^\|[\s:|-]*-[\s:|-|]*$/);
    // 数据行在空行之后
    expect(result).toContain("核心定位");
  });

  it("[长期红线] validateTableIntegrity 应收集不以|开头但含|的数据行", () => {
    // repairMarkdownTables 拆分后的中间状态：表头+分隔行已分行，但数据行不以|开头
    const input = [
      "|维度|亮点|",
      "|------|------|",
      "",
      "**核心定位** |AI Super Agent| 差异化能力 | 数据|",
    ].join("\n");

    const result = validateTableIntegrity(input);
    const lines = result.split("\n");

    // validateTableIntegrity 应把数据行纳入表格并补|前缀
    expect(lines.length).toBeGreaterThanOrEqual(3);
    expect(lines[0]).toBe("|维度|亮点|");
    expect(lines[1]).toMatch(/^\|[\s:|-]*-[\s:|-|]*$/);
    // 数据行应以 | 开头
    const dataLine = lines.find(l => l.includes("核心定位"));
    expect(dataLine).toBeDefined();
    expect(dataLine!.startsWith("|")).toBe(true);
  });

  it("[长期红线] 完整链路：normalizeMarkdown + repairMarkdownTables + validateTableIntegrity 处理截图场景", () => {
    const input = [
      "|维度|亮点|------|------|",
      "",
      "**核心定位** |AI Super Agent (超级AI智能体) **能处理任何任务。| 差异化能力 | 将用户的最佳工作（工作流、策略、经验）转化为 Agent Apps，这些应用可以 全天候自主运行（24/7）|",
    ].join("\n");

    // 完整渲染管线：normalizeMarkdown → repairMarkdownTables → validateTableIntegrity
    const result = validateTableIntegrity(repairMarkdownTables(normalizeMarkdown(input)));
    const lines = result.split("\n");

    // 验证表格结构完整
    expect(lines.length).toBeGreaterThanOrEqual(3);
    expect(lines[0]).toContain("维度");
    expect(lines[0]).toContain("亮点");
    expect(lines[1]).toMatch(/\|[\s:|-]*-[\s:|-|]*\|/);
    // validateTableIntegrity 应把不以|开头但含|的数据行纳入表格并补|前缀
    // 数据行可能在 lines[2]（空行被跳过）或 lines[3]（保留空行）
    const allText = lines.join("\n");
    expect(allText).toContain("核心定位");
    // 数据行应以 | 开头（validateTableIntegrity 补全）
    const dataLine = lines.find((l) => l.includes("核心定位"));
    expect(dataLine).toBeDefined();
    expect(dataLine!.trim().startsWith("|")).toBe(true);
  });
});
