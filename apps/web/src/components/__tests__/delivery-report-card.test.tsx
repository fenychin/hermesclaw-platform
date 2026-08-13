// @vitest-environment jsdom
/**
 * DeliveryReportCard 单元测试
 *
 * A2 修复验证：底部状态条按真实 deliveryStatus 渲染，禁止硬编码"任务完成"。
 * E2 验证：deliveryStatus='failed' 时不显示绿色 check，显示红色 X + 错误信息。
 *
 * 覆盖用例：
 *   E2.1 — deliveryStatus='running' → 显示"执行中…"（非"任务完成"）
 *   E2.2 — deliveryStatus='completed' → 显示"已完成" + reportId 链接
 *   E2.3 — deliveryStatus='failed' → 显示"失败：{errorMessage}"（非绿色 check）
 *   E2.4 — deliveryStatus='partial' → 显示"部分完成"
 *   E2.5 — deliveryStatus='pending' → 显示"等待审批"
 *   E2.6 — deliveryStatus='rolled_back' → 显示"已回滚"
 *   E2.7 — 不传 deliveryStatus（回放历史消息）→ 默认 'running'
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { DeliveryReportCard } from "../pages/new/delivery-report-card";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// 辅助：提取底部状态文本
function getStatusText(): string {
  // 底部状态条在 Separator 之后的 div 中
  const statusContainer = document.querySelector(
    ".flex.items-center.gap-1\\.5.text-xs.text-muted-foreground",
  );
  return statusContainer?.textContent ?? "";
}

describe("DeliveryReportCard · A2 状态渲染", () => {
  it("E2.1 — deliveryStatus='running' → 显示「执行中…」，不显示「任务完成」", () => {
    render(
      <DeliveryReportCard
        content="任务执行中（research.deliverable）。"
        deliveryStatus="running"
      />,
    );
    const status = getStatusText();
    expect(status).toContain("执行中");
    expect(status).not.toContain("任务完成");
    expect(status).not.toContain("已完成");
  });

  it("E2.2 — deliveryStatus='completed' → 显示「已完成」+ reportId 链接", () => {
    render(
      <DeliveryReportCard
        content="## 研究报告\n\n正文内容…"
        deliveryStatus="completed"
        reportId="report-abc-123"
      />,
    );
    const status = getStatusText();
    expect(status).toContain("已完成");
    expect(status).not.toContain("任务完成");
    // reportId 链接存在
    const link = screen.queryByText("查看完整报告");
    expect(link).toBeTruthy();
  });

  it("E2.3 — deliveryStatus='failed' → 显示「失败：{errorMessage}」，不显示绿色 check", () => {
    render(
      <DeliveryReportCard
        content="任务执行中（research.deliverable）。"
        deliveryStatus="failed"
        errorMessage="LLM 调用超时"
      />,
    );
    const status = getStatusText();
    expect(status).toContain("失败");
    expect(status).toContain("LLM 调用超时");
    expect(status).not.toContain("任务完成");
    expect(status).not.toContain("已完成");
  });

  it("E2.4 — deliveryStatus='partial' → 显示「部分完成」", () => {
    render(
      <DeliveryReportCard
        content="部分结果…"
        deliveryStatus="partial"
      />,
    );
    const status = getStatusText();
    expect(status).toContain("部分完成");
    expect(status).not.toContain("任务完成");
  });

  it("E2.5 — deliveryStatus='pending' → 显示「等待审批」", () => {
    render(
      <DeliveryReportCard
        content="等待审批中…"
        deliveryStatus="pending"
      />,
    );
    const status = getStatusText();
    expect(status).toContain("等待审批");
    expect(status).not.toContain("任务完成");
  });

  it("E2.6 — deliveryStatus='rolled_back' → 显示「已回滚」", () => {
    render(
      <DeliveryReportCard
        content="任务已回滚"
        deliveryStatus="rolled_back"
      />,
    );
    const status = getStatusText();
    expect(status).toContain("已回滚");
    expect(status).not.toContain("任务完成");
  });

  it("E2.7 — 不传 deliveryStatus → 默认 'running'（回放历史消息兜底）", () => {
    render(
      <DeliveryReportCard content="历史消息内容…" />,
    );
    const status = getStatusText();
    expect(status).toContain("执行中");
    expect(status).not.toContain("任务完成");
  });

  it("E2.8 — failed 但无 errorMessage → 显示「失败」无冒号", () => {
    render(
      <DeliveryReportCard
        content="任务执行中。"
        deliveryStatus="failed"
      />,
    );
    const status = getStatusText();
    expect(status).toContain("失败");
    // 无 errorMessage 时不应有冒号
    expect(status).not.toContain("失败：");
  });
});
