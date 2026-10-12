// @vitest-environment jsdom
/**
 * TaskExecutionPanel 单元测试
 * P0-M11：验证"任务执行"面板 TodoList 风格渲染 + 退化路径 + 三态。
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { TaskExecutionPanel } from "../pages/new/task-execution-panel";

// ── 模拟 apiClient ──
vi.mock("@/lib/api-client", () => ({
  apiClient: {
    getWorkflowRunStatus: vi.fn(),
  },
}));

import { apiClient } from "@/lib/api-client";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

// ── 1. 退化路径：仅 msgTrace，无 workflowRunId ──

describe("TaskExecutionPanel · 退化路径（纯 chat，无 workflowRunId）", () => {
  it("无 trace 也无 workflowRunId 时显示空状态文案", () => {
    render(<TaskExecutionPanel />);
    fireEvent.click(screen.getByRole("button", { name: /任务执行/ }));
    expect(screen.getByText(/这次对话未触发需要追踪的交付任务/)).toBeTruthy();
    expect(screen.getByText(/暂无任务/)).toBeTruthy();
  });

  it("从 msgTrace.steps 渲染 todo 列表", () => {
    const trace = {
      traceId: "trace-1",
      steps: [
        { id: "s1", type: "intent.parse", status: "completed", label: "解析用户意图" },
        { id: "s2", type: "llm.generate", status: "completed", label: "模型推理与生成", reasoning: "基于上下文回答" },
        { id: "s3", type: "memory.recall", status: "pending", label: "记忆检索" },
      ],
    };
    render(<TaskExecutionPanel trace={trace} defaultOpen />);
    expect(screen.getByTestId("task-execution-panel")).toBeTruthy();
    expect(screen.getByText("解析用户意图")).toBeTruthy();
    expect(screen.getByText("模型推理与生成")).toBeTruthy();
    expect(screen.getByText("记忆检索")).toBeTruthy();
    // 计数：2 完成 / 3 总
    expect(screen.getByText(/2\/3 步已完成/)).toBeTruthy();
  });

  it("流式输出中显示 spinner", () => {
    const trace = {
      steps: [
        { id: "s1", type: "llm.generate", status: "running", label: "正在思考" },
      ],
    };
    const { container } = render(<TaskExecutionPanel trace={trace} defaultOpen streaming />);
    expect(container.querySelector(".animate-spin")).toBeTruthy();
  });

  it("流式过程中空数据不渲染面板", () => {
    const { container } = render(<TaskExecutionPanel trace={{ steps: [] }} streaming />);
    expect(container.querySelector("[data-testid='task-execution-panel']")).toBeNull();
  });

  it("失败步骤标红 + 显示错误信息", () => {
    const trace = {
      steps: [
        { id: "s1", type: "connector.call", status: "failed", label: "调用 GitHub API", errorMessage: "401 Unauthorized" },
      ],
    };
    render(<TaskExecutionPanel trace={trace} defaultOpen />);
    expect(screen.getByText("调用 GitHub API")).toBeTruthy();
    expect(screen.getByText("401 Unauthorized")).toBeTruthy();
  });
});

// ── 2. 主路径：workflowRunId → /api/workflow-runs/[id]/status ──

describe("TaskExecutionPanel · 主路径（workflowRunId）", () => {
  it("拉取成功：从 plan.steps 渲染 todo 列表（带 actionType）", async () => {
    vi.mocked(apiClient.getWorkflowRunStatus).mockResolvedValue({
      status: "running",
      progress: 50,
      plan: {
        planId: "plan-1",
        version: 1,
        status: "approved",
        goal: "实现 TodoList",
        scope: "前端",
        steps: [
          { id: "step-1", label: "梳理 UI 设计", actionType: "agent-call", hasExternalSideEffect: false },
          { id: "step-2", label: "实现组件", actionType: "skill-call", hasExternalSideEffect: true },
        ],
        acceptanceCriteria: [],
        risks: [],
        rollbackPlan: "",
        approvalCheckpointId: null,
      },
      steps: [
        { nodeId: "step-1", nodeType: "agent-call", status: "completed", outputData: null, errorMessage: null },
        { nodeId: "step-2", nodeType: "skill-call", status: "running", outputData: null, errorMessage: null },
      ],
      actionReceipts: [],
      memories: [],
      executionSummaries: [],
    });

    render(<TaskExecutionPanel workflowRunId="run-1" defaultOpen />);
    await waitFor(() => {
      expect(screen.getByText("梳理 UI 设计")).toBeTruthy();
      expect(screen.getByText("实现组件")).toBeTruthy();
    });
    // 摘要正则匹配（"· 1/2 步已完成"）
    expect(screen.getByText(/1\/2 步已完成/)).toBeTruthy();
  });

  it("拉取失败：显示错误信息", async () => {
    vi.mocked(apiClient.getWorkflowRunStatus).mockRejectedValue(new Error("网络异常"));

    render(<TaskExecutionPanel workflowRunId="run-1" defaultOpen />);
    await waitFor(() => {
      // 详情区域中的错误（不是头部 summary）
      expect(screen.getByText(/任务清单加载失败：网络异常/)).toBeTruthy();
    });
  });

  it("加载中显示 spinner", () => {
    vi.mocked(apiClient.getWorkflowRunStatus).mockImplementation(
      () => new Promise(() => {}), // never resolves
    );
    render(<TaskExecutionPanel workflowRunId="run-1" defaultOpen />);
    expect(screen.getByText(/正在从交付计划加载任务清单/)).toBeTruthy();
  });
});

// ── 3. UI 行为 ──

describe("TaskExecutionPanel · UI 行为", () => {
  it("点击头部切换展开/折叠", () => {
    const trace = {
      steps: [{ id: "s1", type: "llm.generate", status: "completed", label: "思考" }],
    };
    render(<TaskExecutionPanel trace={trace} />);
    // 默认折叠
    expect(screen.queryByText("思考")).toBeNull();
    // 点击展开
    fireEvent.click(screen.getByRole("button", { name: /任务执行/ }));
    expect(screen.getByText("思考")).toBeTruthy();
  });

  it("折叠态：默认只渲染紧凑计数徽章，完整描述隐藏在 DOM 中", () => {
    // 防回归：用户曾反馈「任务执行 · 2/2 步已完成」整行在对话末尾过于显眼，妨碍阅读。
    // 新行为：折叠态只显示 icon + 紧凑徽章 (e.g. "2/2")，完整描述「任务执行 · 2/2 步已完成」
    // 默认 display:none，hover 时唤起，文字仍在 DOM 中（a11y / 既有测试兼容）。
    const trace = {
      steps: [
        { id: "s1", type: "llm.generate", status: "completed", label: "s1" },
        { id: "s2", type: "llm.generate", status: "completed", label: "s2" },
      ],
    };
    render(<TaskExecutionPanel trace={trace} />);
    // 紧凑徽章存在并显示核心数字
    const badge = screen.getByTestId("task-execution-compact-badge");
    expect(badge).toBeTruthy();
    expect(badge.textContent).toBe("2/2");
    // 完整描述文字仍在 DOM（a11y + 测试兼容）
    expect(screen.getByText("任务执行")).toBeTruthy();
  });
});
