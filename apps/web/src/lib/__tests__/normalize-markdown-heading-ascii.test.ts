// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { normalizeMarkdown } from "../normalize-markdown";

// ============================================================
// 用户实际遇到的渲染问题样本（逐字摘录）
// 问题1：## 标题后缺空格，react-markdown 不识别为标题
// 问题2：ASCII art 框线图不在代码块内，对齐错乱
// 问题3：### 后缺空格
// ============================================================

const REAL_BROKEN_SAMPLE = `##一、架构层：核心组件关系

┌──────────────────────────────────────────────────────────────┐
│可视化控制台                             │
├──────────┬──────────┬──────────┬──┬──────────┬───────┤
│ 模型管理 │ 智能体池 │ 提示词库 │ 技能库   │ 工作流   │ 记忆 │
│          │(单/多)   │(SysPrompt)│(Skills) │ (含MCP)  │ (RAG) │
└──────────┴──────────┴──┴──────────┴──────────┴───┘
                                    │
                          ┌─────────▼─────────┐
                          │ Harness Runtime   │ (动态工程)
                          │  ┌───────────────┐ │
 │  │  策略引擎     │ │
                          │  │记忆注入     │ │
                          │  │  连接器路由   │
                          │  │  流编排   │ │
 │  └───────────────┘ │
 └───────────────────┘


###4. 技能Skills（可执行函数注册中心） 可视化交互：服务注册表 + 路由测试

**方式：
-每个技能定义为：名称、输入schema、输出schema、URL（本地/远程）、认证方式。
支持技能链（组合多个技能）`;

describe("normalizeMarkdown - ATX 标题修复 + ASCII art 包裹", () => {
  // ============================================================
  // 测试1：## 标题后缺空格应被修复
  // ============================================================
  it("##一、 → ## 一、：ATX 标题 # 后缺空格应补空格", () => {
    const input = "##一、架构层：核心组件关系";
    const result = normalizeMarkdown(input);
    // 应修复为 ## 一、
    expect(result).toContain("## 一、");
    // 不应保留原始的 ##一（无空格）
    expect(result).not.toMatch(/^##[^\s#]/m);
  });

  // ============================================================
  // 测试2：### 后缺空格应被修复
  // ============================================================
  it("###4. → ### 4.：三级标题后缺空格应补空格", () => {
    const input = "###4. 技能Skills（可执行函数注册中心）";
    const result = normalizeMarkdown(input);
    expect(result).toContain("### 4.");
    expect(result).not.toMatch(/^###[^\s#]/m);
  });

  // ============================================================
  // 测试3：已有空格的标题不应被修改（幂等性）
  // ============================================================
  it("幂等性：已有空格的标题不应被修改", () => {
    const input = "## 一、正常的标题";
    const result = normalizeMarkdown(input);
    expect(result).toBe(input);
  });

  // ============================================================
  // 测试4：代码块内的 # 注释不应被修复
  // ============================================================
  it("安全性：代码块内的 # 注释不应被修改", () => {
    const input = [
      "```python",
      "# 这是一行 Python 注释",
      "x = 1",
      "## 另一行注释",
      "```",
      "##正常标题",
    ].join("\n");
    const result = normalizeMarkdown(input);
    // 代码块内的 # 注释应保持原样
    expect(result).toContain("# 这是一行 Python 注释");
    expect(result).toContain("## 另一行注释");
    // 代码块外的 ## 正常标题应被修复
    expect(result).toContain("## 正常标题");
  });

  // ============================================================
  // 测试5：ASCII art 框线图应被包裹在代码块内
  // ============================================================
  it("ASCII art 框线图应被自动包裹在 ``` 代码块内", () => {
    const input = [
      "一些正文",
      "",
      "┌──────────────────┐",
      "│  这是一个框      │",
      "└──────────────────┘",
      "",
      "更多正文",
    ].join("\n");
    const result = normalizeMarkdown(input);
    const lines = result.split("\n");
    // 应在某处出现 ``` 代码块围栏
    const fenceCount = lines.filter((l) => l.trim().startsWith("```")).length;
    expect(fenceCount).toBeGreaterThanOrEqual(2);

    // 框线字符应位于代码块内
    let inBlock = false;
    let boxInBlock = false;
    for (const line of lines) {
      if (line.trim().startsWith("```")) {
        inBlock = !inBlock;
        continue;
      }
      if (inBlock && /[\u2500-\u257F]/.test(line)) {
        boxInBlock = true;
      }
    }
    expect(boxInBlock).toBe(true);
  });

  // ============================================================
  // 测试6：用户复现样本应同时修复标题和 ASCII art
  // ============================================================
  it("用户复现样本：标题修复 + ASCII art 包裹 + 闭合未配对加粗", () => {
    const result = normalizeMarkdown(REAL_BROKEN_SAMPLE);
    const lines = result.split("\n");

    console.log("[修复后内容]:\n" + result);

    // 断言1：##一、 应修复为 ## 一、
    expect(result).toContain("## 一、架构层");

    // 断言2：###4. 应修复为 ### 4.
    expect(result).toContain("### 4. 技能Skills");

    // 断言3：ASCII art 框线图应被包裹在代码块内
    let inBlock = false;
    let boxInBlock = false;
    for (const line of lines) {
      if (line.trim().startsWith("```")) {
        inBlock = !inBlock;
        continue;
      }
      if (inBlock && /[\u2500-\u257F]/.test(line)) {
        boxInBlock = true;
      }
    }
    expect(boxInBlock).toBe(true);

    // 断言4：未闭合的 ** 应被闭合
    // 原 **方式： 缺少闭合，修复后 ** 数量应为偶数
    const boldCount = (result.match(/\*\*/g) || []).length;
    expect(boldCount % 2).toBe(0);
  });

  // ============================================================
  // 测试7：幂等性——对正常内容不破坏
  // ============================================================
  it("幂等性：正常的 Markdown 内容不应被破坏", () => {
    const normalContent = [
      "## 正常标题",
      "",
      "这是一段普通段落，包含 **加粗** 和 *斜体*。",
      "",
      "```python",
      "print('hello')",
      "```",
      "",
      "- 列表项 1",
      "- 列表项 2",
    ].join("\n");
    const result = normalizeMarkdown(normalContent);
    // 标题应保持不变
    expect(result).toContain("## 正常标题");
    // 代码块应保持不变
    expect(result).toContain("```python");
    expect(result).toContain("print('hello')");
    // 段落内容不应被破坏
    expect(result).toContain("**加粗**");
    expect(result).toContain("*斜体*");
  });

  // ============================================================
  // 测试8：负向测试——单行偶然出现框线字符不包裹
  // ============================================================
  it("负向测试：单行偶然出现框线字符不应被包裹", () => {
    const input = "这句话里有一个 │ 竖线字符，但不是 ASCII art";
    const result = normalizeMarkdown(input);
    // 不应被包裹在代码块内（只有单行，不是连续 2 行以上）
    expect(result).not.toContain("```");
  });

  // ============================================================
  // 测试9：已在代码块内的 ASCII art 不重复包裹
  // ============================================================
  it("安全性：已在代码块内的 ASCII art 不应被重复包裹", () => {
    const input = [
      "```",
      "┌──────┐",
      "│ test │",
      "└──────┘",
      "```",
    ].join("\n");
    const result = normalizeMarkdown(input);
    // 代码块围栏数量应为 2（原有的），不应增加
    const fenceCount = (result.match(/^```/gm) || []).length;
    expect(fenceCount).toBe(2);
  });

  // ============================================================
  // 测试10：列表项 - 后缺空格应被修复
  // ============================================================
  it("-每个技能 → - 每个技能：列表项 - 后缺空格应补空格", () => {
    const input = "-每个技能定义为：名称、输入schema";
    const result = normalizeMarkdown(input);
    expect(result).toContain("- 每个技能");
    expect(result).not.toMatch(/^-[^\s-]/m);
  });

  // ============================================================
  // 测试11：已有空格的列表项不应被修改（幂等性）
  // ============================================================
  it("幂等性：已有空格的列表项不应被修改", () => {
    const input = "- 正常的列表项";
    const result = normalizeMarkdown(input);
    expect(result).toBe(input);
  });

  // ============================================================
  // 测试12：-- 删除线和 --- 分隔线不应被误判为列表项
  // ============================================================
  it("安全性：-- 删除线和 --- 分隔线不应被误判", () => {
    const input = [
      "---",
      "",
      "这是 --- 分隔线后的内容",
      "",
      "--删除线文本--",
    ].join("\n");
    const result = normalizeMarkdown(input);
    // --- 分隔线应保持不变
    expect(result).toContain("---");
    // -- 删除线应保持不变（不应被改为 - -删除线）
    expect(result).toContain("--删除线文本--");
  });
});
