// @vitest-environment jsdom
// DeepResearchLiveCard —— 深度研究实时过程卡片组件测试
// 覆盖：
//  - running 状态展示计时/阶段/子问题进度/实时来源，且存在取消按钮
//  - 点击取消触发 onCancel
//  - 错误状态展示失败文案
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { DeepResearchLiveCard } from "../deep-research-live-card";
import type { DeepResearchLiveState } from "@/hooks/use-deep-research-stream";

function running(): DeepResearchLiveState {
  return {
    status: "running",
    phase: "execution",
    subQueryTotal: 4,
    subQueryDone: 2,
    sources: [
      { url: "https://example.com/a", title: "来源甲" },
      { url: "https://example.com/b", title: "来源乙" },
    ],
    elapsedMs: 125_000,
    error: null,
    startedAt: Date.now() - 125_000,
  };
}

describe("DeepResearchLiveCard", () => {
  it("running 态展示计时、阶段、子问题进度与实时来源", () => {
    render(<DeepResearchLiveCard live={running()} />);
    expect(screen.getByTestId("deep-research-live-card")).toBeInTheDocument();
    // 计时 125s → 02:05
    expect(screen.getByTestId("deep-research-elapsed").textContent).toContain("02:05");
    // 阶段：检索 高亮
    expect(screen.getByTestId("deep-research-phase-execution").textContent).toContain("多路检索");
    // 子问题进度 2/4
    expect(screen.getByTestId("deep-research-subquery").textContent).toContain("2/4");
    // 实时来源标题
    expect(screen.getByTestId("deep-research-source-list").textContent).toContain(
      "已发现 2 个参考来源",
    );
    expect(screen.getByText("来源甲")).toBeInTheDocument();
  });

  it("running 态提供取消按钮并触发 onCancel", () => {
    const onCancel = vi.fn();
    render(<DeepResearchLiveCard live={running()} onCancel={onCancel} />);
    fireEvent.click(screen.getByTestId("deep-research-cancel"));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("错误状态展示失败原因", () => {
    const err = { ...running(), status: "error" as const, error: "深度研究服务超时" };
    render(<DeepResearchLiveCard live={err} />);
    expect(screen.getByTestId("deep-research-error").textContent).toContain("深度研究服务超时");
  });

  it("综合阶段展示合成提示", () => {
    const synth = { ...running(), phase: "aggregator" as const, status: "synth" as const };
    render(<DeepResearchLiveCard live={synth} onCancel={vi.fn()} />);
    expect(screen.getByTestId("deep-research-synth").textContent).toContain("综合");
  });
});