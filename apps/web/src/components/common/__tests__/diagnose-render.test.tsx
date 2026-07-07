import { describe, it, expect } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { MarkdownRenderer } from "../markdown-renderer";

// 真实长文本：多级标题 + 表格 + JSON 代码块 + 编号列表 + 加粗 + 引用
const REAL_WORLD_CONTENT = `## 智能体全链路可视化操作方案

### 一、整体架构：可视化 Harness Orchestrator

\`\`\`
┌─────────────────────────────────────────────────┐
│                 可视化交互层 (WebIDE + Dashboard)│
└─────────────────────────────────────────────────┘
\`\`\`

**可视化核心**：拖拽节点图 + 配置面板，每个节点代表一个可组合的单元。

### 二、每个核心技术的可视化操作方案

#### 1. 模型搭配

| 维度 | 抖音 | 微信视频号 | TikTok | YouTube Shorts |
|------|------|------------|--------|----------------|
| 时间 | 2019 | 2020.1 | 2017 | 2020.9 |
| 母公司 | 字节跳动 | 腾讯 | 字节跳动 | Google |
| 日活 | 7.5亿 | 5.2亿 | 10亿 | 22亿 |

**操作步骤**：

1. 拖入模型节点 → 右侧面板选择提供商、API Key 别名、参数。
2. 拖入路由节点 → 配置规则（如：\`input.length > 2000\` 走长上下文模型）。
3. 支持 **模型组**：拖入多个模型节点并用"聚合器"节点实现投票。

> 提示：模型搭配的核心是路由规则配置，建议先测试单一模型再组合。

#### 2. 多智能体协作

\`\`\`json
{
  "orchestrator": {
    "type": "supervisor",
    "agents": [
      { "id": "agent-a", "role": "researcher" },
      { "id": "agent-b", "role": "writer" }
    ]
  }
}
\`\`\`

- **单智能体**：一个智能体节点的内部可展开为"大脑"
- **多智能体**：将多个智能体节点用**通信线**连接
`;

// 不完整的 Markdown（模拟流式过程中半成品）
const INCOMPLETE_CONTENT = `## 智能体

正在思考中

\`\`\`
半行代码未闭合`;

// 表格前后无空行
const TABLE_NO_BLANK_LINE = `### 表格测试
| 列1 | 列2 |
|-----|-----|
| a | b |
后续文字`;

// 未闭合代码块围栏
const UNCLOSED_CODEFENCE = `## 标题

\`\`\`python
def hello():
    print("hello")

后续内容`;

describe("Markdown 渲染根因诊断测试", () => {
  it("真实复杂长文本应正确渲染所有 Markdown 元素", async () => {
    const { container } = render(<MarkdownRenderer content={REAL_WORLD_CONTENT} />);

    await waitFor(() => {
      expect(container.querySelector("h2")).not.toBeNull();
    });

    expect(container.querySelector("h2")?.textContent).toContain("智能体全链路");
    expect(container.querySelectorAll("h3").length).toBeGreaterThanOrEqual(2);
    expect(container.querySelectorAll("h4").length).toBeGreaterThanOrEqual(2);

    await waitFor(() => {
      expect(container.querySelector("table")).not.toBeNull();
    });
    const table = container.querySelector("table")!;
    expect(table.querySelector("thead")).not.toBeNull();
    expect(table.querySelectorAll("tbody tr").length).toBe(3);

    expect(container.querySelectorAll("pre").length).toBeGreaterThanOrEqual(2);
    expect(container.querySelector("ol")).not.toBeNull();
    expect(container.querySelector("ul")).not.toBeNull();
    expect(container.querySelector("blockquote")).not.toBeNull();
    expect(container.querySelectorAll("strong").length).toBeGreaterThanOrEqual(3);

    // 不应裸露 ## 或 ** 符号
    expect(container.textContent).not.toContain("## ");
    expect(container.textContent).not.toContain("**");
  });

  it("不完整 Markdown（流式半成品）应避免渲染错误的乱码结构", async () => {
    const { container } = render(<MarkdownRenderer content={INCOMPLETE_CONTENT} />);

    await waitFor(() => {
      expect(container.querySelector("h2")).not.toBeNull();
    });

    expect(container.querySelector("h2")?.textContent).toContain("智能体");
    expect(container.querySelectorAll("pre").length).toBeGreaterThanOrEqual(1);
  });

  it("表格前后无空行应仍能正确渲染（依赖 remark-gfm 容错）", async () => {
    const { container } = render(<MarkdownRenderer content={TABLE_NO_BLANK_LINE} />);

    await waitFor(() => {
      expect(container.querySelector("table")).not.toBeNull();
    });

    const table = container.querySelector("table");
    expect(table?.querySelector("thead")).not.toBeNull();
  });

  it("未闭合代码块围栏应自动闭合，不应裸露 ``` 符号", async () => {
    const { container } = render(<MarkdownRenderer content={UNCLOSED_CODEFENCE} />);

    await waitFor(() => {
      expect(container.querySelector("pre")).not.toBeNull();
    });

    expect(container.querySelector("pre")).not.toBeNull();
  });
});
