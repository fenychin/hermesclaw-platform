import { describe, it, expect } from "vitest";
import { normalizeMarkdown } from "../normalize-markdown";

describe("normalizeMarkdown", () => {
  it("未闭合代码块围栏应自动补全", () => {
    const input = "## 标题\n\n```python\ndef hello():\n    print(\"hello\")\n";
    const result = normalizeMarkdown(input);

    // 末尾应补一个 ```
    expect(result.endsWith("```\n")).toBe(true);

    // 围栏数应为偶数
    const fenceCount = (result.match(/^`{3,}/gm) || []).length;
    expect(fenceCount % 2).toBe(0);
  });

  it("已闭合代码块围栏不应被改动", () => {
    const input = "```python\nprint(1)\n```\n";
    const result = normalizeMarkdown(input);
    // 不应添加额外的 ```
    const fenceCount = (result.match(/^`{3,}/gm) || []).length;
    expect(fenceCount).toBe(2);
    expect(result).toBe(input);
  });

  it("未闭合加粗 ** 应自动补全", () => {
    const input = "这是一个**重要的功能，**关键";
    const result = normalizeMarkdown(input);

    // ** 出现次数应为偶数
    const boldCount = (result.match(/\*\*/g) || []).length;
    expect(boldCount % 2).toBe(0);
  });

  it("表格前后无空行应自动补空行", () => {
    const input = "### 表格测试\n| 列1 | 列2 |\n|-----|-----|\n| a | b |\n后续文字";
    const result = normalizeMarkdown(input);

    // 表格行前应有空行（在 | 列1 | 之前）
    const lines = result.split("\n");
    const tableStartIndex = lines.findIndex((l) => l.includes("| 列1 |"));
    expect(tableStartIndex).toBeGreaterThan(0);
    expect(lines[tableStartIndex - 1].trim()).toBe("");

    // 表格行后应有空行（在 后续文字 之前）
    const afterIndex = lines.findIndex((l) => l.includes("后续文字"));
    expect(afterIndex).toBeGreaterThan(0);
    expect(lines[afterIndex - 1].trim()).toBe("");
  });

  it("空字符串和非字符串输入安全处理", () => {
    expect(normalizeMarkdown("")).toBe("");
    // @ts-expect-error 测试非字符串输入
    expect(normalizeMarkdown(null)).toBe(null);
    // @ts-expect-error 测试非字符串输入
    expect(normalizeMarkdown(undefined)).toBe(undefined);
  });

  it("已闭合加粗不应被改动", () => {
    const input = "这是 **已闭合** 的文本";
    const result = normalizeMarkdown(input);
    // ** 计数应保持偶数
    const boldCount = (result.match(/\*\*/g) || []).length;
    expect(boldCount % 2).toBe(0);
    expect(result).toBe(input);
  });

  it("代码块内的 ** 不应被误判为加粗", () => {
    const input = "```js\nconst a = 1 ** 2;\nconst b = 2 ** 3;\n```\n";
    const result = normalizeMarkdown(input);

    // 不应在末尾补 **（代码块内的 ** 不算）
    expect(result.endsWith("**")).toBe(false);
  });

  it("复杂真实内容应保持幂等", () => {
    const input = `## 标题

### 子标题

\`\`\`python
print("hello")
\`\`\`

| 列1 | 列2 |
|-----|-----|
| a | b |

**加粗** 文本
`;
    const result = normalizeMarkdown(input);
    // 已闭合的内容应保持不变（幂等）
    expect(result).toBe(input);
  });

  // ============================================================
  // 长期回归红线测试：真实 LLM 输出复现样本
  // ============================================================

  it("[长期红线] 截图样本：带冒号对齐符的压缩表格应正确重建", () => {
    // 用户截图中的真实内容（原文逐字摘录）
    // 分隔行使用 |:---:|:---|:---| 格式（带冒号对齐符）
    // 行边界使用 || 紧挨双管道
    const SCREENSHOT_SAMPLE =
      "|推荐指数|主题(EN)|策略说明||:---:|:---|:---||★★★(强烈推荐)|DEWA Listed 5kW & 10kW Iners - Ready Stock in Dubai|直击核心利益。开门见山点出客户最关心的 DEWA 认证和现货优势，专业且高效。||★☆☆(推荐)|GreenTech x [Your Company Name]: Local Support, Zero Risks for Your Solar Projects|痛点解决导向。强调本地支持和零风险。||★☆☆(备选)|**just Made in China. Made for the Middle East**|观念重塑，引发好奇。通过对比挑战了对中国制造的刻板印象。|";

    const result = normalizeMarkdown(SCREENSHOT_SAMPLE);
    const lines = result.split("\n");

    // 关键断言1：必须拆分为多行（表头 + 分隔行 + 3 数据行 = 至少 5 行）
    expect(lines.length).toBeGreaterThanOrEqual(5);

    // 关键断言2：表头行应包含列名
    const headerLine = lines.find((l) => l.includes("推荐指数"));
    expect(headerLine).toBeDefined();
    expect(headerLine).toContain("主题(EN)");
    expect(headerLine).toContain("策略说明");

    // 关键断言3：分隔行应为标准格式 |------|------|------|
    const sepLine = lines.find((l) => /^\|[\s:|-]*-[\s:|-|]*$/.test(l.trim()));
    expect(sepLine).toBeDefined();

    // 关键断言4：数据行应各自独立
    const allDataText = lines.join("\n");
    expect(allDataText).toContain("★★★(强烈推荐)");
    expect(allDataText).toContain("★☆☆(推荐)");
    expect(allDataText).toContain("★☆☆(备选)");
    expect(allDataText).toContain("DEWA Listed");
    expect(allDataText).toContain("GreenTech");
    expect(allDataText).toContain("Made in China");
  });

  it("[长期红线] 模式A：GPT 风格压缩表格（无换行 + 标准分隔行）", () => {
    // GPT 典型输出：整个表格无换行，分隔行标准 |---|
    const GPT_SAMPLE =
      "| 平台 | 日活 | 母公司 ||---|---|---|| 抖音 | 7亿 | 字节 || 快手 | 3亿 | 快手科技 || 视频号 | 5亿 | 腾讯 |";

    const result = normalizeMarkdown(GPT_SAMPLE);
    const lines = result.split("\n");

    expect(lines.length).toBeGreaterThanOrEqual(5);
    expect(lines.some((l) => l.includes("抖音"))).toBe(true);
    expect(lines.some((l) => l.includes("快手"))).toBe(true);
    expect(lines.some((l) => l.includes("视频号"))).toBe(true);
  });

  it("[长期红线] 模式B：Claude 风格压缩表格（带冒号对齐 + || 边界）", () => {
    // Claude 典型输出：分隔行带 :---: 居中对齐，行边界 || 紧挨
    const CLAUDE_SAMPLE =
      "| 指标 | Q1 | Q2 | Q3 ||:---:|:---:|:---:|:---:|| 营收 | 100万 | 150万 | 200万 || 利润 | 20万 | 35万 | 50万 || 增长率 | - | 50% | 33% |";

    const result = normalizeMarkdown(CLAUDE_SAMPLE);
    const lines = result.split("\n");

    expect(lines.length).toBeGreaterThanOrEqual(5);
    const allText = lines.join("\n");
    expect(allText).toContain("营收");
    expect(allText).toContain("利润");
    expect(allText).toContain("增长率");
  });

  it("[长期红线] 模式C：单元格内含加粗/链接的压缩表格", () => {
    // 单元格内含 markdown 格式（加粗、链接）
    const RICH_SAMPLE =
      "| 功能 | 说明 | 链接 ||---|---|---|| **认证** | DEWA 认证通过 | [详情](https://example.com) || **库存** | 现货 500 台 | [下单](https://shop.com) |";

    const result = normalizeMarkdown(RICH_SAMPLE);
    const lines = result.split("\n");

    // 此样本有换行，应被正确解析（幂等）
    // 但如果是压缩格式，也应能修复
    const allText = result;
    expect(allText).toContain("**认证**");
    expect(allText).toContain("[详情]");
  });

  it("[长期红线] 模式D：DeepSeek 风格（表格紧邻标题无空行）", () => {
    // DeepSeek 典型输出：标题后直接跟表格，无空行分隔
    const DEEPSEEK_SAMPLE = "### 平台对比\n| 平台 | 日活 |\n|---|---|\n| 抖音 | 7亿 |";

    const result = normalizeMarkdown(DEEPSEEK_SAMPLE);
    const lines = result.split("\n");

    // 表格前应自动补空行
    const tableIdx = lines.findIndex((l) => l.includes("| 平台 |"));
    expect(tableIdx).toBeGreaterThan(0);
    expect(lines[tableIdx - 1].trim()).toBe("");
  });

  it("[长期红线] 模式E：Qwen 风格（列表项 - 后缺空格 + 表格混合）", () => {
    // Qwen 典型输出：列表项标记后缺空格
    const QWEN_SAMPLE = "## 要点\n-每个技能包含以下组件\n-LLM + System Prompt\n- Skills + Memory";

    const result = normalizeMarkdown(QWEN_SAMPLE);

    // 列表项 - 后应补空格
    expect(result).toContain("- 每个技能");
    expect(result).toContain("- LLM");
    expect(result).toContain("- Skills");
  });

  // ============================================================
  // 跨行加粗泄漏修复回归测试（2026-07-09）
  // ============================================================

  it("[长期红线] 模式F：跨行加粗泄漏（每行各1个**，全局偶数但行内未配对）", () => {
    // LLM 常见输出：** 在一行开、下一行关
    // 旧版 closeUnclosedBold 只统计全局偶数，不做处理 → ** 泄漏
    const CROSS_LINE_BOLD =
      "- **价格敏感度：中高，但呈指数型增长。Ahmed层面表现为中等，更看重稳定性；但在老板层面，价格敏感度极高，他会为了1-2%的折扣与你周旋数周。";

    const result = normalizeMarkdown(CROSS_LINE_BOLD);
    const lines = result.split("\n");

    // 第一行应有闭合的 **（行尾补 **）
    expect(lines[0]).toMatch(/\*\*[^*]*\*\*$/);
    // 不应有裸露的 ** 出现在行首（未被配对）
    for (const line of lines) {
      // 每行的 ** 数量应为偶数
      const boldCount = (line.match(/\*\*/g) || []).length;
      expect(boldCount % 2).toBe(0);
    }
  });

  it("[长期红线] 跨行加粗：全局奇数在末尾闭合（不逐行修复）", () => {
    const input = "- **价格敏感度：中高\n  敏感度极高，他会为了折扣周旋。";

    const result = normalizeMarkdown(input);
    const lines = result.split("\n");

    // 全局 ** 计数为 1（奇数）→ 在内容末尾补一个 ** 闭合
    // 设计决策（2026-07-09）：不逐行修复，避免误伤正常跨行加粗
    const totalBoldCount = (result.match(/\*\*/g) || []).length;
    expect(totalBoldCount % 2).toBe(0);
    // 末尾应有 ** 闭合
    expect(result.endsWith("**")).toBe(true);
    // 第一行保持原样（不逐行补 **）
    expect(lines[0]).toBe("- **价格敏感度：中高");
  });

  it("[长期红线] 跨行加粗：全局偶数不补（交由渲染层兜底）", () => {
    const input = "- **价格敏感度：中高\n- **敏感度极高，他会为了折扣周旋。";

    const result = normalizeMarkdown(input);
    const lines = result.split("\n");

    // 全局 ** 计数为 2（偶数）→ 不补 **
    // 注意：逐行看每行各1个**（奇数），但全局偶数所以不修复
    // 跨行加粗的视觉泄漏由 p renderer fallback 兜底处理
    const totalBoldCount = (result.match(/\*\*/g) || []).length;
    expect(totalBoldCount % 2).toBe(0);
    // 不应在末尾补 **
    expect(result.endsWith("**")).toBe(false);
    // 内容不被修改
    expect(result).toBe(input);
  });

  it("[长期红线] 跨行加粗：已正确配对的不受影响（幂等）", () => {
    const input = "- **已闭合** 的文本\n- **另一个** 加粗";

    const result = normalizeMarkdown(input);
    expect(result).toBe(input);
  });

  it("[长期红线] **** 加粗泄漏应被修复为 **", () => {
    const input = "- ****：**Run It All**统领一切/全盘运行";
    const result = normalizeMarkdown(input);
    // **** 应被替换为 **（独立的 4 星号错误标记）
    expect(result).toContain("**：**Run It All**");
    // **** 不应出现在结果中
    expect(result).not.toContain("****");
    // 全局 ** 计数应为偶数（closeUnclosedBold 会在末尾补 ** 闭合）
    const boldCount = (result.match(/\*\*/g) || []).length;
    expect(boldCount % 2).toBe(0);
  });

  it("[长期红线] ******（bold+italic）不应被误修", () => {
    const input = "- ******bold italic****** 文本";
    const result = normalizeMarkdown(input);
    // ****** 不应被修改（后面紧跟 *）
    expect(result).toBe(input);
  });

  it("[长期红线] 分隔行被空格拆碎应被修复", () => {
    const input = "| 层级 | 关键词 | 解读 |\n|---| |---| |---|\n| 层 | 内容 | 说明 |";
    const result = normalizeMarkdown(input);
    // 分隔行应被重建为标准格式
    expect(result).toContain("| ------ | ------ | ------ |");
    // 不应包含拆碎的分隔行
    expect(result).not.toContain("|---| |---|");
  });

  it("[长期红线] 代码块后紧跟加粗文本应补空行", () => {
    // 代码块闭合后紧跟 **加粗** 文本，react-markdown 无法正确解析
    const input = "```bash\necho hello\n```\n**这个命令会做什么？**";
    const result = normalizeMarkdown(input);
    // 代码块和加粗文本之间应有空行
    expect(result).toContain("```\n\n**这个命令会做什么？**");
  });

  it("[长期红线] 代码块后已有空行不应重复补", () => {
    const input = "```bash\necho hello\n```\n\n**这个命令会做什么？**";
    const result = normalizeMarkdown(input);
    // 已有空行，不应重复补
    expect(result).toBe(input);
  });
});
