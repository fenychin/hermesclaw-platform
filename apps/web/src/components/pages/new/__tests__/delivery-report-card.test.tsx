// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeAll } from "vitest";
import { render, screen, fireEvent, cleanup, within, waitFor } from "@testing-library/react";

import { DeliveryReportCard } from "../delivery-report-card";

// 预加载 streamdown-renderer 模块，避免首个测试因首次 import 延迟导致 waitFor 超时
// （MarkdownRenderer 内部通过 next/dynamic 懒加载 streamdown-renderer）
beforeAll(async () => {
  await import("@/components/common/streamdown-renderer")
})

afterEach(() => cleanup());

// ============ 测试夹具 ============

const REPORT_WITH_TABLE_CODE_DIFF = `
# 任务交付报告

## A. 本次变更目标
优化消息渲染层级。

## B. 涉及文件
| 文件 | 改动 |
| --- | --- |
| conversation-area.tsx | 修改 |
| reasoning-trace-panel.tsx | 修改 |

## C. 代码示例
\`\`\`plaintext
const x = 1;
\`\`\`

## D. 风险点
本次变更 +494 -52 行。
`;

const REPORT_NO_DIFF = `
# 简单报告

## A. 第一部分
内容一。

## B. 第二部分
内容二。

## C. 第三部分
内容三。
`;

// ============ 测试用例 ============

describe("DeliveryReportCard", () => {
  it("传入含 3 个字母分节 + 1 个表格 + 1 个代码块的 Markdown，渲染出对应数量的分节标题、表格、代码卡片", async () => {
    render(<DeliveryReportCard content={REPORT_WITH_TABLE_CODE_DIFF} />);

    // 应渲染 DeliveryReportCard 根
    expect(screen.getByTestId("delivery-report-card")).toBeTruthy();

    // 等待懒加载 MarkdownRenderer 渲染完成（占位 "渲染中…" 消失）
    await waitFor(() => {
      expect(screen.getByText("A. 本次变更目标")).toBeTruthy();
    }, { timeout: 15000 });

    // 应渲染 A/B/C/D 4 个分节标题（h2）
    expect(screen.getByText("A. 本次变更目标")).toBeTruthy();
    expect(screen.getByText("B. 涉及文件")).toBeTruthy();
    expect(screen.getByText("C. 代码示例")).toBeTruthy();
    expect(screen.getByText("D. 风险点")).toBeTruthy();

    // 应渲染 1 个表格（table 元素）
    const tables = document.querySelectorAll("table");
    expect(tables.length).toBe(1);

    // 应渲染 1 个代码卡片（markdown-renderer 的 code block 顶部栏含 "plaintext" 语言标签）
    await waitFor(() => {
      expect(screen.getByText("plaintext")).toBeTruthy();
    }, { timeout: 15000 });
  });

  it("传入不含 diff 统计信息的报告内容，不渲染文件变更统计卡片", () => {
    render(<DeliveryReportCard content={REPORT_NO_DIFF} />);

    // 不应渲染 diff-stats-card
    expect(screen.queryByTestId("diff-stats-card")).toBeNull();
  });

  it("传入含 diff 统计信息的报告内容，渲染文件变更统计卡片且数字正确", () => {
    render(<DeliveryReportCard content={REPORT_WITH_TABLE_CODE_DIFF} />);

    // 应渲染 diff-stats-card
    const diffCard = screen.getByTestId("diff-stats-card");
    expect(diffCard).toBeTruthy();

    // diff 数字被 React 拆为 +/- 和数字两个节点，用正则匹配
    expect(within(diffCard).getByText(/\+\s*494/)).toBeTruthy();
    expect(within(diffCard).getByText(/−\s*52/)).toBeTruthy();
  });

  it("代码块卡片包含复制按钮，点击后触发 clipboard 写入", async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, {
      clipboard: { writeText: writeTextMock },
    });

    render(<DeliveryReportCard content={REPORT_WITH_TABLE_CODE_DIFF} />);

    // Streamdown 代码块复制按钮：title="Copy Code"（英文，由库内置）
    const copyBtn = await screen.findByTitle("Copy Code", {}, { timeout: 15000 });
    expect(copyBtn).toBeTruthy();

    fireEvent.click(copyBtn);

    // 应调用 navigator.clipboard.writeText
    expect(writeTextMock).toHaveBeenCalled();
    // 写入内容应包含代码 "const x = 1;"
    const writtenArg = writeTextMock.mock.calls[0][0] as string;
    expect(writtenArg).toContain("const x = 1;");
  });

  it("底部复制按钮点击后触发 clipboard 写入报告全文", async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, {
      clipboard: { writeText: writeTextMock },
    });

    render(<DeliveryReportCard content={REPORT_NO_DIFF} />);

    const copyBtn = screen.getByLabelText("复制报告");
    expect(copyBtn).toBeTruthy();

    fireEvent.click(copyBtn);

    expect(writeTextMock).toHaveBeenCalled();
    const writtenArg = writeTextMock.mock.calls[0][0] as string;
    expect(writtenArg).toContain("简单报告");
  });

  it("不传 references 时不渲染参考内容胶囊", () => {
    render(<DeliveryReportCard content={REPORT_NO_DIFF} />);

    // 不应渲染 references-trigger
    expect(screen.queryByTestId("references-trigger")).toBeNull();
  });

  it("传入 references 时渲染参考内容胶囊", () => {
    render(
      <DeliveryReportCard
        content={REPORT_NO_DIFF}
        references={[
          { type: "memory", label: "客户偏好", excerpt: "FOB 报价" },
          { type: "skill", label: "代码审查", excerpt: "通过" },
        ]}
      />,
    );

    expect(screen.getByTestId("references-trigger")).toBeTruthy();
    expect(screen.getByText("参考内容")).toBeTruthy();
  });
});
