import { describe, it, expect } from "vitest";
import { validateLlmMarkdownOutput } from "@/lib/server/llm-output-guard";

describe("validateLlmMarkdownOutput", () => {
  it("通过标准 Markdown 内容", () => {
    const content = `# 标题

这是一段正文。

| 列1 | 列2 |
| --- | --- |
| A | B |

- 列表项
`;
    const result = validateLlmMarkdownOutput(content);
    expect(result.ok).toBe(true);
    expect(result.issues).toHaveLength(0);
  });

  it("检测未闭合代码块", () => {
    const content = "```yaml\nkey: value\n正文继续";
    const result = validateLlmMarkdownOutput(content);
    expect(result.ok).toBe(false);
    expect(result.issues.some((i) => i.type === "unclosed-code-fence")).toBe(true);
  });

  it("检测代码块内 Markdown 标题", () => {
    const content = "```yaml\n### 6.2 主要外部依赖\n```";
    const result = validateLlmMarkdownOutput(content);
    expect(result.ok).toBe(false);
    expect(result.issues.some((i) => i.type === "markdown-title-in-code-block")).toBe(true);
  });

  it("检测代码块内 Markdown 表格", () => {
    const content = "```yaml\n| 后端依赖 | 用途 |\n|---|---|\n| express | Web 框架 |\n```";
    const result = validateLlmMarkdownOutput(content);
    expect(result.ok).toBe(false);
    expect(result.issues.some((i) => i.type === "markdown-table-in-code-block")).toBe(true);
  });

  it("检测无分隔行压缩表格", () => {
    const content = "| 文件 | 说明 || .env | 敏感信息 || docker-compose.yml | 编排 |";
    const result = validateLlmMarkdownOutput(content);
    expect(result.ok).toBe(false);
    expect(result.issues.some((i) => i.type === "compressed-table-no-separator")).toBe(true);
  });

  it("检测缺少分隔行的表格", () => {
    const content = "| 文件 | 说明 |\n| .env | 敏感信息 |";
    const result = validateLlmMarkdownOutput(content);
    expect(result.ok).toBe(false);
    expect(result.issues.some((i) => i.type === "table-missing-separator")).toBe(true);
  });

  it("检测未闭合加粗", () => {
    const content = "这是 **加粗未闭合";
    const result = validateLlmMarkdownOutput(content);
    expect(result.ok).toBe(false);
    expect(result.issues.some((i) => i.type === "unclosed-bold")).toBe(true);
  });
});
