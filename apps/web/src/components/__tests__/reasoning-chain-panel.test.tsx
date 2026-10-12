// @vitest-environment jsdom
/**
 * ReasoningChainPanel 单元测试
 * P0-M11：验证"查看 AI 推理过程"面板：trace 分组 + 参考资料溯源 + 三态。
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { ReasoningChainPanel } from "../pages/new/reasoning-chain-panel";

vi.mock("@/lib/api-client", () => ({
  apiClient: {
    getWorkflowRunStatus: vi.fn(),
  },
}));

import { apiClient } from "@/lib/api-client";

// 模拟 fetch（用于 /api/reasoning-traces/[id]）
const fetchMock = vi.fn();
global.fetch = fetchMock as unknown as typeof global.fetch;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  fetchMock.mockReset();
});

// ── 1. 退化路径：仅 msgTrace ──

describe("ReasoningChainPanel · 退化路径（无 traceId）", () => {
  it("无任何数据时显示空状态", () => {
    render(<ReasoningChainPanel />);
    fireEvent.click(screen.getByRole("button", { name: /切换 AI 推理过程/ }));
    expect(screen.getByText(/这次对话暂无完整推理链路记录/)).toBeTruthy();
  });

  it("从 msgTrace.steps 渲染分组（决策 / 模型推理）", () => {
    const trace = {
      traceId: "trace-1",
      steps: [
        { id: "s1", type: "intent.parse", status: "completed", label: "解析意图" },
        { id: "s2", type: "llm.generate", status: "completed", label: "模型生成", reasoning: "思考链…" },
      ],
    };
    render(<ReasoningChainPanel trace={trace} defaultOpen />);
    // 找到所有分组徽章
    expect(screen.getByText("决策")).toBeTruthy();
    expect(screen.getByText("模型推理")).toBeTruthy();
    // 展开所有分组（通过触发原生 toggle 事件，绕过 JSDOM summary 点击差异）
    act(() => {
      const details = document.querySelectorAll("details");
      details.forEach((d) => {
        (d as HTMLDetailsElement).open = true;
        d.dispatchEvent(new Event("toggle", { bubbles: true }));
      });
    });
    // 现在应该能看到步骤 label
    expect(screen.getByText("解析意图")).toBeTruthy();
    expect(screen.getByText("模型生成")).toBeTruthy();
  });

  it("展开分组显示步骤详情（reasoning 原文不展示，属于日志隔离职责）", () => {
    const trace = {
      traceId: "trace-1",
      steps: [
        { id: "s1", type: "llm.generate", status: "completed", label: "模型生成", reasoning: "思考过程 A" },
      ],
    };
    render(<ReasoningChainPanel trace={trace} defaultOpen />);
    act(() => {
      const details = document.querySelector("details")!;
      (details as HTMLDetailsElement).open = true;
      details.dispatchEvent(new Event("toggle", { bubbles: true }));
    });
    // 步骤 label 仍然展示
    expect(screen.getByText("模型生成")).toBeTruthy();
    // reasoning 原文不展示（Hermes 内核内部决策链，不是用户内容）
    expect(screen.queryByText("思考过程 A")).toBeNull();
  });

  it("流式中显示极简折叠入口", () => {
    const trace = {
      steps: [{ id: "s1", type: "llm.generate", status: "running", label: "正在生成" }],
    };
    render(<ReasoningChainPanel trace={trace} streaming />);
    expect(screen.getByTestId("reasoning-chain-panel")).toBeTruthy();
    expect(screen.getByText(/查看 AI 推理过程/)).toBeTruthy();
  });

  it("流式过程中尚无推理数据时不渲染面板", () => {
    render(<ReasoningChainPanel trace={{ steps: [] }} streaming />);
    expect(screen.queryByTestId("reasoning-chain-panel")).toBeNull();
  });

  it("折叠态：默认只渲染紧凑计数徽章，完整描述隐藏在 DOM 中", () => {
    // 防回归：用户曾反馈「查看 AI 推理过程 · 2 组 · 2 步」整行在对话末尾过于显眼，妨碍阅读。
    // 新行为：折叠态只显示 icon + 紧凑徽章 (e.g. "2 步")，完整描述默认 display:none，hover 唤起。
    const trace = {
      traceId: "trace-1",
      steps: [
        { id: "s1", type: "intent.parse", status: "completed", label: "解析意图" },
        { id: "s2", type: "llm.generate", status: "completed", label: "模型生成" },
      ],
    };
    render(<ReasoningChainPanel trace={trace} />);
    // 紧凑徽章存在并显示核心步数
    const badge = screen.getByTestId("reasoning-chain-compact-badge");
    expect(badge).toBeTruthy();
    expect(badge.textContent).toBe("2 步");
    // 完整描述文字仍在 DOM（a11y + 测试兼容）
    expect(screen.getByText("查看 AI 推理过程")).toBeTruthy();
  });
});

// ── 2. 主路径：traceId + workflowRunId ──

describe("ReasoningChainPanel · 主路径（traceId）", () => {
  it("回放时拉取 /api/reasoning-traces/[id] 获取完整 trace", async () => {
    fetchMock.mockResolvedValueOnce({
      json: async () => ({
        success: true,
        data: {
          traceId: "trace-stored",
          steps: [
            { id: "s1", type: "memory.recall", status: "completed", label: "检索记忆" },
            { id: "s2", type: "llm.generate", status: "completed", label: "生成回答" },
          ],
        },
      }),
    });

    render(<ReasoningChainPanel traceId="trace-stored" defaultOpen />);
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith("/api/reasoning-traces/trace-stored");
    });
    // 展开分组以查看步骤 label（querySelectorAll 拿到所有 summary）
    await waitFor(() => {
      const summaries = document.querySelectorAll("details > summary");
      summaries.forEach((s) => fireEvent.click(s));
    });
    expect(screen.getByText("检索记忆")).toBeTruthy();
    expect(screen.getByText("生成回答")).toBeTruthy();
  });

  it("拉取失败时显示错误", async () => {
    fetchMock.mockResolvedValueOnce({
      json: async () => ({ success: false, error: "trace not found" }),
    });
    render(<ReasoningChainPanel traceId="trace-bad" defaultOpen />);
    await waitFor(() => {
      // 详情区域中的错误（不是头部 summary）
      expect(screen.getByText(/推理链路加载失败：trace not found/)).toBeTruthy();
    });
  });
});

// ── 3. 参考资料溯源 ──

describe("ReasoningChainPanel · 参考资料溯源", () => {
  it("从 workflowRun 拉取 ActionReceipt + Memory 显示为参考资料", async () => {
    fetchMock.mockResolvedValueOnce({
      json: async () => ({ success: true, data: { steps: [] } }),
    });
    vi.mocked(apiClient.getWorkflowRunStatus).mockResolvedValue({
      status: "completed",
      progress: 100,
      plan: null,
      steps: [],
      actionReceipts: [
        {
          receiptId: "rcp-1",
          receiptHash: "abc123",
          taskId: null,
          connectorId: "github",
          outcome: "success",
          executedAt: "2026-07-14T10:00:00Z",
          errorCode: null,
          failureReason: null,
          retryable: null,
          durationMs: 250,
          version: "v1",
        },
      ],
      memories: [
        {
          id: "mem-1",
          type: "user_preference",
          summary: "用户偏好深色主题",
          source: "chat",
          createdAt: "2026-07-14T09:00:00Z",
        },
      ],
      executionSummaries: [],
    });

    render(
      <ReasoningChainPanel
        traceId="trace-1"
        workflowRunId="run-1"
        defaultOpen
      />,
    );

    await waitFor(() => {
      // 标题
      expect(screen.getByText("参考资料溯源")).toBeTruthy();
    });
    // 限定在 references section 内查找（避免与 trace dataSources 重复）
    const refsSection = screen.getByTestId("trace-references-section");
    // github 出现在 ReferenceCard 标题里
    expect(within(refsSection).getByText(/github/)).toBeTruthy();
    // 记忆标题用 getAllByText（label + excerpt 都有同源 summary）
    const memMatches = within(refsSection).getAllByText(/用户偏好深色主题/);
    expect(memMatches.length).toBeGreaterThan(0);
  });
});
