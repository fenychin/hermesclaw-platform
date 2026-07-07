import { describe, it, expect } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { MarkdownRenderer } from "@/components/common/markdown-renderer";

// 用户复现样本：4列6行压缩表格
const REPRO_SAMPLE = "| 阶段 | 时间 | 操作 | AI 负责度 | |------|------------|-----------| |3 轮提问交互 | 2-3 分钟 | 用户回答，AI 实时解析 | 70%（提问生成、意图理解） | | 智能体组装 | 30 秒 | 语义生成完整配置：系统提示词、技能清单、MCP 列表、记忆类型、Harness 策略、模型路由规则、多智能体拓扑 | 100% | | 配置可视化预览 | 1 分钟 | 可交互预览（类似前面提到的智能体卡片、工作流画布缩略图），用户拖动微调（可选） | 85%（AI 自动生成，用户可选调整） | | 执行预演（可选） | 2-4 分钟 | 若用户提供样例，在沙箱环境中运行一次并输出结果 | 100%（沙箱执行） | | 人类验收与结果判定 | 最后 1-2 分钟 | 用户检查输出是否符合预期，可一键\"批准\"或\"修改后批准\"。若批准，智能体正式上线（部署到实时环境） | 10%（人类验收决策） |";

describe("压缩表格重建 - 组件渲染验证", () => {
  it("复现样本应渲染为 <table>，tbody 内有 5 行 <tr>", async () => {
    const { container } = render(<MarkdownRenderer content={REPRO_SAMPLE} />);

    await waitFor(() => {
      expect(container.querySelector("table")).not.toBeNull();
    }, { timeout: 5000 });

    const table = container.querySelector("table");
    expect(table).not.toBeNull();

    // thead 应存在（表头）
    expect(table!.querySelector("thead")).not.toBeNull();

    // tbody 应存在
    expect(table!.querySelector("tbody")).not.toBeNull();

    // tbody 内应有 5 行 <tr>（5 个数据行）
    const bodyRows = table!.querySelectorAll("tbody tr");
    expect(bodyRows.length).toBe(5);

    // 验证关键字内容存在
    const tableText = table!.textContent || "";
    expect(tableText).toContain("阶段");
    expect(tableText).toContain("智能体组装");
    expect(tableText).toContain("配置可视化预览");
    expect(tableText).toContain("执行预演");
    expect(tableText).toContain("人类验收");

    // 不应裸露 |---| 分隔行
    expect(tableText).not.toContain("---");
  });

  it("正常表格不应被重建器破坏", async () => {
    const normalTable = `| 列1 | 列2 |
|-----|-----|
| a | b |
| c | d |`;

    const { container } = render(<MarkdownRenderer content={normalTable} />);

    await waitFor(() => {
      expect(container.querySelector("table")).not.toBeNull();
    }, { timeout: 5000 });

    const table = container.querySelector("table");
    expect(table).not.toBeNull();
    expect(table!.querySelectorAll("tbody tr").length).toBe(2);
  });

  it("普通文本中的 | 符号不应被误渲染为表格", async () => {
    const normalText = `这是一段普通文本，包含 a || b 和 c | d 这样的内容。

第二段也有 | 符号 | 但不是表格。`;

    const { container } = render(<MarkdownRenderer content={normalText} />);

    await waitFor(() => {
      expect(container.querySelector("p")).not.toBeNull();
    }, { timeout: 5000 });

    // 不应渲染出表格
    expect(container.querySelector("table")).toBeNull();
  });
});
