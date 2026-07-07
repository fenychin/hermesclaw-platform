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
});
