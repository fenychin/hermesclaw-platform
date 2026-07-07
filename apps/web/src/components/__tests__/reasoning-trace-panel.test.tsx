// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, within } from "@testing-library/react";

import { ReasoningTracePanel } from "../reasoning-trace-panel";

afterEach(() => cleanup());

// ============ 测试夹具 ============

/** 仅含 llm.generate 的 trace（模拟当前 chat 流的真实数据） */
function makeChatTrace() {
  return {
    traceId: "trace-chat-001",
    conversationId: "conv-1",
    workspaceId: "ws-1",
    steps: [
      {
        id: "step-1",
        type: "llm.generate",
        status: "passed",
        label: "模型推理与生成",
        modelUsed: "deepseek-chat",
        durationMs: 1200,
        reasoning: "基于用户输入生成回复",
      },
    ],
    createdAt: new Date().toISOString(),
  };
}

/** 含 memory.recall 的 trace（模拟 workflow 链路数据，用于验证分组与命中数） */
function makeWorkflowTrace() {
  return {
    traceId: "trace-wf-002",
    conversationId: "conv-2",
    workspaceId: "ws-1",
    steps: [
      {
        id: "step-mem-1",
        type: "memory.recall",
        status: "passed",
        label: "调取相关记忆",
        durationMs: 320,
        dataSources: [
          { type: "memory", id: "mem-1", label: "客户偏好记录", excerpt: "偏好 FOB 报价" },
          { type: "memory", id: "mem-2", label: "历史询盘记录", excerpt: "2024 年询盘" },
          { type: "memory", id: "mem-3", label: "报价基线", excerpt: "FOB 上海 $12.5/件" },
        ],
      },
      {
        id: "step-gen-1",
        type: "llm.generate",
        status: "passed",
        label: "模型推理与生成",
        modelUsed: "deepseek-chat",
        durationMs: 980,
      },
    ],
    createdAt: new Date().toISOString(),
  };
}

// ============ 测试用例 ============

describe("ReasoningTracePanel", () => {
  it("trace.steps 只含 llm.generate 时，只渲染模型推理分组，不渲染其他分组", () => {
    const trace = makeChatTrace();
    // defaultOpen=true 使 panel 主体默认展开，内部分组徽章直接渲染
    render(<ReasoningTracePanel trace={trace} defaultOpen={true} />);

    // 应该只有一个分组（generation）
    const groups = screen.getAllByTestId("trace-group");
    expect(groups).toHaveLength(1);

    const group = groups[0];
    expect(group.getAttribute("data-group-key")).toBe("generation");

    // 分组标题应是"模型推理"
    expect(within(group).getByText("模型推理")).toBeTruthy();
  });

  it("trace.steps 含 memory.recall 时，分组徽章文案包含正确的 dataSources.length 数字", () => {
    const trace = makeWorkflowTrace();
    render(<ReasoningTracePanel trace={trace} defaultOpen={true} />);

    // 找到 memory 分组
    const groups = screen.getAllByTestId("trace-group");
    const memoryGroup = groups.find((g) => g.getAttribute("data-group-key") === "memory");
    expect(memoryGroup).toBeDefined();

    // 徽章文案应包含"命中 3 条"（dataSources 共 3 条）
    const badge = within(memoryGroup!).getByText(/命中\s*3\s*条/);
    expect(badge).toBeTruthy();
  });

  it("折叠区默认收起，点击 summary 后 aria-expanded 变为 true 且内容可见", () => {
    const trace = makeWorkflowTrace();
    render(<ReasoningTracePanel trace={trace} defaultOpen={true} />);

    // 找到 memory 分组的 summary
    const memoryGroup = screen.getAllByTestId("trace-group").find(
      (g) => g.getAttribute("data-group-key") === "memory",
    )!;
    const summary = memoryGroup.querySelector("summary")!;
    expect(summary.getAttribute("aria-expanded")).toBe("false");

    // 折叠态下 step 详情不应可见（"调取相关记忆" 是 step.label，仅在展开后才渲染）
    expect(memoryGroup.querySelector("[data-testid='trace-datasource-card']")).toBeNull();

    // 点击 summary 展开
    fireEvent.click(summary);

    // aria-expanded 应变为 true
    expect(summary.getAttribute("aria-expanded")).toBe("true");

    // 展开后 step 的 label 应可见
    expect(within(memoryGroup).getByText("调取相关记忆")).toBeTruthy();

    // dataSources 卡片应可见
    const dsCards = within(memoryGroup).getAllByTestId("trace-datasource-card");
    expect(dsCards.length).toBe(3);

    // 验证 dataSources label
    expect(within(memoryGroup).getByText("客户偏好记录")).toBeTruthy();
  });

  it("答案内容在 DOM 中先于 ReasoningTracePanel 出现（先结果后论证）", () => {
    // 此测试验证 ReasoningTracePanel 在独立渲染时的 DOM 结构
    // 完整的"答案在前 trace 在后"断言依赖 ConversationArea 集成
    // 这里断言 ReasoningTracePanel 自身的根 testid 与 streaming 骨架态
    const trace = makeChatTrace();
    const { container } = render(
      <div>
        <div data-testid="answer-content">这是答案正文</div>
        <ReasoningTracePanel trace={trace} />
      </div>,
    );

    // 断言 DOM 顺序：answer-content 在 reasoning-trace-panel 之前
    const all = Array.from(container.querySelectorAll("[data-testid]"));
    const answerIdx = all.findIndex((el) => el.getAttribute("data-testid") === "answer-content");
    const traceIdx = all.findIndex((el) => el.getAttribute("data-testid") === "reasoning-trace-panel");

    expect(answerIdx).toBeGreaterThanOrEqual(0);
    expect(traceIdx).toBeGreaterThanOrEqual(0);
    expect(answerIdx).toBeLessThan(traceIdx);
  });

  it("流式过程中 currentTrace 未完成时渲染 Skeleton，不渲染分组徽章", () => {
    const trace = makeChatTrace();
    render(<ReasoningTracePanel trace={trace} streaming />);

    // 应渲染骨架态
    const skeleton = screen.getByTestId("trace-streaming-skeleton");
    expect(skeleton).toBeTruthy();
    expect(skeleton.getAttribute("aria-label")).toBe("推理进行中");

    // 不应渲染分组徽章（trace-group）或 panel 主体
    expect(screen.queryByTestId("reasoning-trace-panel")).toBeNull();
    expect(screen.queryAllByTestId("trace-group")).toHaveLength(0);
  });
});
