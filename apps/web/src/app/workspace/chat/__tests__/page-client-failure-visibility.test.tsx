/**
 * @vitest-environment jsdom
 *
 * CHAT-P0.1: page-client 失败可见性组件测试
 *
 * 验收标准:
 * - 503 / 空 SSE / CONTEXT_BLOCKED 三种失败状态下保留用户输入
 * - 页面显示错误和 traceId/requestId
 * - 不显示空 assistant message
 * - 不被欢迎态覆盖（QuickCards / 欢迎语不渲染）
 *
 * 策略：mock useConversationAnswerRuntime/useChat 返回失败状态，
 *      mock 子组件记录 props，断言渲染分支正确。
 *      不修改任何生产源代码。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import type { ReactNode } from "react";

// ─── Mock hooks（必须在 import page-client 之前） ─────────────────────

const mockUseConversationAnswerRuntime = vi.fn();
const mockUseChat = vi.fn();
const mockUseModelPreference = vi.fn();
const mockUseUiStore = vi.fn();
const mockUseAgentStore = vi.fn();

vi.mock("@/hooks/useChat", () => ({
  useChat: () => mockUseChat(),
}));

vi.mock("@/hooks/use-conversation-answer-runtime", () => ({
  useConversationAnswerRuntime: () => mockUseConversationAnswerRuntime(),
}));

vi.mock("@/hooks/use-model-preference", () => ({
  useModelPreference: () => mockUseModelPreference(),
}));

vi.mock("@/stores/ui-store", () => ({
  useUiStore: (selector: (s: unknown) => unknown) => mockUseUiStore(selector),
}));

vi.mock("@/stores/agent-store", () => ({
  useAgentStore: () => mockUseAgentStore(),
}));

// ─── Mock 子组件（记录 props） ─────────────────────────────────────────

const conversationAreaPropsLog: Array<Record<string, unknown>> = [];
const commandBoxPropsLog: Array<Record<string, unknown>> = [];
let quickCardsRendered = false;
let searchEntryBoardPropsLog: Array<Record<string, unknown>> = [];

vi.mock("@/components/pages/new/conversation-area", () => ({
  ConversationArea: (props: Record<string, unknown>) => {
    conversationAreaPropsLog.push(props);
    return <div data-testid="conversation-area" />;
  },
}));

vi.mock("@/components/pages/new/command-box", () => ({
  CommandBox: (props: Record<string, unknown>) => {
    commandBoxPropsLog.push(props);
    return <div data-testid="command-box" />;
  },
}));

vi.mock("@/components/pages/new/quick-cards", () => ({
  QuickCards: () => {
    quickCardsRendered = true;
    return <div data-testid="quick-cards" />;
  },
}));

vi.mock("@/components/pages/new/search-entry-board", () => ({
  SearchEntryBoard: (props: Record<string, unknown>) => {
    searchEntryBoardPropsLog.push(props);
    return <div data-testid="search-entry-board" />;
  },
}));

vi.mock("@/components/pages/new/quick-workflow-form", () => ({
  QuickWorkflowForm: () => <div data-testid="quick-workflow-form" />,
}));

vi.mock("@/components/pages/new/risk-confirm-dialog", () => ({
  RiskConfirmDialog: () => null,
}));

vi.mock("@/components/pages/new/delivery-card", () => ({
  DeliveryCard: () => null,
}));

vi.mock("@/components/pages/new/industry-pack-reminder", () => ({
  IndustryPackReminder: () => null,
}));

vi.mock("@/components/pages/new/workflow-context-confirm-card", () => ({
  WorkflowContextConfirmCard: () => null,
}));

vi.mock("@/components/common/PageTransition", () => ({
  PageTransition: ({ children }: { children: ReactNode }) => (
    <>{children}</>
  ),
}));

vi.mock("@/components/ui/button", () => ({
  Button: () => null,
}));

vi.mock("@/app/workspace/agents/_components/new-agent-dialog", () => ({
  NewAgentDialog: () => null,
}));

// ─── Mock next/navigation（Suspense 需要） ─────────────────────────────

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
  }),
  useSearchParams: () => new URLSearchParams(),
}));

// ─── Mock framer-motion ────────────────────────────────────────────────

vi.mock("framer-motion", () => ({
  motion: {
    div: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  },
  AnimatePresence: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

// ─── Mock lucide-react ─────────────────────────────────────────────────

vi.mock("lucide-react", () => ({
  Plus: () => null,
  Bot: () => null,
}));

// ─── Mock sonner ───────────────────────────────────────────────────────

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
    warning: vi.fn(),
    success: vi.fn(),
    loading: vi.fn(),
    dismiss: vi.fn(),
  },
}));

// ─── Mock fetch（page-client 挂载时调用 /api/auth/session） ────────────

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

// ─── 导入被测组件（在 mock 之后） ──────────────────────────────────────

import NewTopicPage from "@/app/workspace/chat/page-client";

// ─── 默认 hook 返回值工厂 ──────────────────────────────────────────────

function makeBaseUseChatReturn(overrides: Record<string, unknown> = {}) {
  return {
    messages: [],
    isStreaming: false,
    streamingContent: "",
    error: null,
    conversationId: null,
    sendMessage: vi.fn(),
    stopStreaming: vi.fn(),
    clearMessages: vi.fn(),
    loadConversation: vi.fn().mockResolvedValue(undefined),
    currentTrace: null,
    ...overrides,
  };
}

function makeBaseAnswerRuntimeReturn(overrides: Record<string, unknown> = {}) {
  return {
    renderableMessages: [],
    isEnabled: false,
    isStreaming: false,
    error: null,
    activeAnswerId: null,
    activeRequestId: null,
    sendMessage: vi.fn(),
    cancel: vi.fn(),
    recover: vi.fn(),
    reset: vi.fn(),
    clearMessages: vi.fn(),
    loadLegacyMessages: vi.fn(),
    ...overrides,
  };
}

function makeBaseModelPreferenceReturn(overrides: Record<string, unknown> = {}) {
  return {
    selectedModelId: "test-model",
    handleModelChange: vi.fn(),
    getApiModelId: vi.fn().mockReturnValue("test-model"),
    ...overrides,
  };
}

function makeBaseUiStoreReturn() {
  const state = {
    newTopicInput: "",
    setNewTopicInput: vi.fn(),
    newTopicPendingSystemPrompt: null,
    setNewTopicPendingSystemPrompt: vi.fn(),
    clearNewTopicInput: vi.fn(),
    setNewTopicModelId: vi.fn(),
  };
  return (selector: (s: unknown) => unknown) => selector(state);
}

function setupBaseMocks() {
  mockUseChat.mockReturnValue(makeBaseUseChatReturn());
  mockUseConversationAnswerRuntime.mockReturnValue(
    makeBaseAnswerRuntimeReturn(),
  );
  mockUseModelPreference.mockReturnValue(makeBaseModelPreferenceReturn());
  mockUseUiStore.mockImplementation(makeBaseUiStoreReturn());
  mockUseAgentStore.mockReturnValue({
    createAgent: vi.fn(),
    selectedAgentId: null,
  });
  mockFetch.mockResolvedValue({
    ok: false,
    json: async () => ({}),
  });
}

/** 用户消息（LegacyChatMessage 类型） */
function makeUserMessage(content: string) {
  return {
    kind: "legacy-chat" as const,
    id: `msg-user-${Math.random()}`,
    role: "user" as const,
    content,
    timestamp: new Date(),
  };
}

/**
 * AnswerCardMessage（failed phase，无 answer，模拟失败 optimistic card）。
 * errorCode 参数让 fixture 可复用于不同失败场景。
 */
function makeFailedAnswerCard(
  answerId: string,
  requestId: string,
  errorCode = "STREAM_TERMINATED_WITHOUT_RESULT",
  errorMessage = "流提前结束，未收到完成事件",
) {
  return {
    kind: "answer-runtime" as const,
    answerId,
    conversationId: "conv-test-001",
    messageId: `msg-${answerId}`,
    // answer 为 undefined：流式失败未收到终事件
    stream: {
      phase: "failed" as const,
      label: "生成失败",
      deltaBySection: {},
      startedAt: new Date(),
      lastEventAt: new Date(),
      answerId,
      traceId: requestId,
      recoverable: false,
      error: {
        code: errorCode,
        message: errorMessage,
        retryable: true,
      },
    },
    createdAt: new Date(),
    userQuerySummary: "用户提问摘要",
  };
}

// ─── 测试 ─────────────────────────────────────────────────────────────

describe("CHAT-P0.1: page-client 失败可见性", () => {
  beforeEach(() => {
    setupBaseMocks();
    conversationAreaPropsLog.length = 0;
    commandBoxPropsLog.length = 0;
    searchEntryBoardPropsLog = [];
    quickCardsRendered = false;
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  // ───────────────────────────────────────────────────────────────────
  // 场景 1：legacy useChat 路径 503 失败
  // ───────────────────────────────────────────────────────────────────
  it("useChat 路径 503 失败：保留用户输入，显示错误含 traceId，不显示空 assistant message，不渲染欢迎态", () => {
    const userMsg = makeUserMessage("什么是 TypeScript？");
    const errorMsgWithTraceId =
      "请求失败（503）· traceId: trace-503-test";

    // useChat 路径：messages 含用户消息（无空 assistant），error 含 traceId
    mockUseChat.mockReturnValue(
      makeBaseUseChatReturn({
        messages: [
          {
            id: userMsg.id,
            role: "user" as const,
            content: userMsg.content,
            timestamp: userMsg.timestamp,
          },
        ],
        error: errorMsgWithTraceId,
        conversationId: "conv-test-001",
      }),
    );
    // answer runtime 未启用
    mockUseConversationAnswerRuntime.mockReturnValue(
      makeBaseAnswerRuntimeReturn({ isEnabled: false }),
    );

    render(<NewTopicPage />);

    // ─── 断言 1：用户消息保留（传给 ConversationArea） ───────────────
    expect(conversationAreaPropsLog).toHaveLength(1);
    const areaProps = conversationAreaPropsLog[0];
    const messages = areaProps.messages as Array<{ role: string; content: string }>;
    expect(messages).toHaveLength(1);
    expect(messages[0].role).toBe("user");
    expect(messages[0].content).toBe("什么是 TypeScript？");

    // ─── 断言 2：错误显示在 CommandBox，含 traceId ───────────────────
    expect(commandBoxPropsLog).toHaveLength(1);
    const cmdProps = commandBoxPropsLog[0];
    expect(cmdProps.error).toBe(errorMsgWithTraceId);
    expect(String(cmdProps.error)).toContain("traceId: trace-503-test");

    // ─── 断言 3：不显示空 assistant message ──────────────────────────
    // messages 仅含 1 条 user 消息，无 assistant 空消息
    const assistantMessages = messages.filter((m) => m.role === "assistant");
    expect(assistantMessages).toHaveLength(0);

    // ─── 断言 4：不被欢迎态覆盖（QuickCards 不渲染） ──────────────────
    // hasMessages=true（messages.length > 0），QuickCards 只在 !hasMessages 时渲染
    expect(quickCardsRendered).toBe(false);
  });

  // ───────────────────────────────────────────────────────────────────
  // 场景 2：answer runtime 路径空 SSE 失败
  // ───────────────────────────────────────────────────────────────────
  it("answer runtime 路径空 SSE 失败：保留用户输入，显示错误含 traceId/requestId，不渲染欢迎态", () => {
    const requestId = "trace-empty-sse-001";
    const userMsg = makeUserMessage("什么是 React？");

    // answer runtime 启用，renderableMessages 含用户消息 + failed AnswerCard
    // failed AnswerCard 模拟"空 SSE 流提前结束"：stream.phase=failed，answer=undefined
    mockUseConversationAnswerRuntime.mockReturnValue(
      makeBaseAnswerRuntimeReturn({
        isEnabled: true,
        isStreaming: false,
        renderableMessages: [userMsg, makeFailedAnswerCard("ans-empty-001", requestId)],
        error: {
          code: "STREAM_TERMINATED_WITHOUT_RESULT",
          message: `流提前结束，未收到完成事件 · traceId: ${requestId}`,
          retryable: true,
        },
        activeRequestId: requestId,
      }),
    );
    mockUseChat.mockReturnValue(
      makeBaseUseChatReturn({
        conversationId: "conv-test-001",
      }),
    );

    render(<NewTopicPage />);

    // ─── 断言 1：用户消息保留（renderableMessages 传给 ConversationArea）
    expect(conversationAreaPropsLog).toHaveLength(1);
    const areaProps = conversationAreaPropsLog[0];
    const renderableMessages = areaProps.renderableMessages as Array<{
      kind: string;
      role?: string;
      content?: string;
    }>;
    expect(renderableMessages).toBeDefined();
    expect(renderableMessages.length).toBeGreaterThanOrEqual(1);
    // 第一条是用户消息
    const userMsgInRenderable = renderableMessages.find(
      (m) => m.kind === "legacy-chat" && m.role === "user",
    );
    expect(userMsgInRenderable).toBeDefined();
    expect(userMsgInRenderable!.content).toBe("什么是 React？");

    // ─── 断言 2：错误显示在 CommandBox，含 traceId 和 requestId ──────
    expect(commandBoxPropsLog).toHaveLength(1);
    const cmdProps = commandBoxPropsLog[0];
    const errorStr = String(cmdProps.error);
    expect(errorStr).toContain("traceId: " + requestId);
    expect(errorStr).toContain("requestId: " + requestId);

    // ─── 断言 3：AnswerCard 处于 failed phase（不创建空 assistant content）
    const failedAnswerCard = renderableMessages.find(
      (m) => m.kind === "answer-runtime",
    ) as {
      kind: string;
      stream: { phase: string; error?: { code: string } };
      answer?: unknown;
    } | undefined;
    expect(failedAnswerCard).toBeDefined();
    expect(failedAnswerCard!.stream.phase).toBe("failed");
    expect(failedAnswerCard!.stream.error?.code).toBe(
      "STREAM_TERMINATED_WITHOUT_RESULT",
    );
    // answer 为 undefined（未收到完成事件，不构造空 answer）
    expect(failedAnswerCard!.answer).toBeUndefined();

    // ─── 断言 4：不被欢迎态覆盖 ──────────────────────────────────────
    expect(quickCardsRendered).toBe(false);
  });

  // ───────────────────────────────────────────────────────────────────
  // 场景 3：answer runtime 路径 CONTEXT_BLOCKED 失败
  // ───────────────────────────────────────────────────────────────────
  it("answer runtime 路径 CONTEXT_BLOCKED 失败：保留用户输入，显示错误含 traceId/requestId，不渲染欢迎态", () => {
    const requestId = "trace-cb-blocked-001";
    const userMsg = makeUserMessage("解释一下 Circuit Breaker");

    mockUseConversationAnswerRuntime.mockReturnValue(
      makeBaseAnswerRuntimeReturn({
        isEnabled: true,
        isStreaming: false,
        renderableMessages: [
          userMsg,
          makeFailedAnswerCard(
            "ans-cb-001",
            requestId,
            "CONTEXT_BLOCKED",
            "上下文安全熔断已触发，暂时无法生成回答",
          ),
        ],
        error: {
          code: "CONTEXT_BLOCKED",
          message: "上下文安全熔断已触发，暂时无法生成回答，请联系管理员或等待审批恢复",
          retryable: true,
        },
        activeRequestId: requestId,
      }),
    );
    mockUseChat.mockReturnValue(
      makeBaseUseChatReturn({
        conversationId: "conv-test-002",
      }),
    );

    render(<NewTopicPage />);

    // ─── 断言 1：用户消息保留 ────────────────────────────────────────
    expect(conversationAreaPropsLog).toHaveLength(1);
    const areaProps = conversationAreaPropsLog[0];
    const renderableMessages = areaProps.renderableMessages as Array<{
      kind: string;
      role?: string;
      content?: string;
    }>;
    const userMsgInRenderable = renderableMessages.find(
      (m) => m.kind === "legacy-chat" && m.role === "user",
    );
    expect(userMsgInRenderable).toBeDefined();
    expect(userMsgInRenderable!.content).toBe("解释一下 Circuit Breaker");

    // ─── 断言 2：错误显示在 CommandBox，含 requestId ─────────────────
    expect(commandBoxPropsLog).toHaveLength(1);
    const cmdProps = commandBoxPropsLog[0];
    const errorStr = String(cmdProps.error);
    // combinedError = error.message + " · requestId: " + activeRequestId
    expect(errorStr).toContain("上下文安全熔断已触发");
    expect(errorStr).toContain("requestId: " + requestId);

    // ─── 断言 3：AnswerCard 处于 failed phase，错误码 CONTEXT_BLOCKED
    const failedAnswerCard = renderableMessages.find(
      (m) => m.kind === "answer-runtime",
    ) as {
      kind: string;
      stream: { phase: string; error?: { code: string } };
      answer?: unknown;
    } | undefined;
    expect(failedAnswerCard).toBeDefined();
    expect(failedAnswerCard!.stream.phase).toBe("failed");
    expect(failedAnswerCard!.stream.error?.code).toBe("CONTEXT_BLOCKED");
    // answer 为 undefined（失败时未构造 answer，不显示空 content）
    expect(failedAnswerCard!.answer).toBeUndefined();

    // ─── 断言 4：不被欢迎态覆盖 ──────────────────────────────────────
    expect(quickCardsRendered).toBe(false);
  });

  // ───────────────────────────────────────────────────────────────────
  // 场景 4：hasMessages 强制 true（answer runtime 失败但 renderableMessages 为空）
  // ───────────────────────────────────────────────────────────────────
  it("answer runtime 失败但 renderableMessages 为空：hasMessages 强制 true，不渲染欢迎态，错误仍显示", () => {
    const requestId = "trace-empty-renderable-001";

    // 关键场景：STARTED 前失败，renderableMessages 为空，但 error 存在
    mockUseConversationAnswerRuntime.mockReturnValue(
      makeBaseAnswerRuntimeReturn({
        isEnabled: true,
        isStreaming: false,
        renderableMessages: [], // 空！
        error: {
          code: "UNEXPECTED_CONTENT_TYPE",
          message: "响应非 SSE 流（content-type: application/json）",
          retryable: false,
        },
        activeRequestId: requestId,
      }),
    );
    mockUseChat.mockReturnValue(
      makeBaseUseChatReturn({
        conversationId: "conv-test-003",
      }),
    );

    render(<NewTopicPage />);

    // ─── 断言 1：hasMessages=true（因 answerRuntime.error 存在），
    //           QuickCards 不渲染（不被欢迎态覆盖） ─────────────────────
    expect(quickCardsRendered).toBe(false);

    // ─── 断言 2：错误仍显示在 CommandBox ────────────────────────────
    expect(commandBoxPropsLog).toHaveLength(1);
    const cmdProps = commandBoxPropsLog[0];
    const errorStr = String(cmdProps.error);
    expect(errorStr).toContain("响应非 SSE 流");
    expect(errorStr).toContain("requestId: " + requestId);

    // ─── 断言 3：ConversationArea 被渲染（hasMessages=true 才渲染）
    expect(conversationAreaPropsLog).toHaveLength(1);

    // ─── 断言 4：renderableMessages 为空（不创建空 assistant message）
    const areaProps = conversationAreaPropsLog[0];
    const renderableMessages = areaProps.renderableMessages as unknown[];
    expect(Array.isArray(renderableMessages)).toBe(true);
    expect(renderableMessages.length).toBe(0);
  });
});
