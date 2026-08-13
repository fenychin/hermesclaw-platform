// @vitest-environment jsdom
/**
 * CHAT-P0-OBSERVABILITY: useChat 空输出保护回归测试
 *
 * 验收标准:
 * - HTTP 200 + 空 body → 不创建空 assistant message，落为 error 状态
 * - SSE 无 delta（只有 [DONE]）→ 不创建空 assistant message
 * - JSON 非 deliverable（content-type 异常）→ 不静默完成，error 含 traceId
 * - 503 → 不创建空白对话，error 含 traceId
 *
 * 对应 A-J 计划 H 节"失败后的回滚/降级路径"中的 legacy useChat 列。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

// ============================================================
// Mock 依赖（必须在 import useChat 之前声明）
// ============================================================

vi.mock("@/lib/api-client", () => ({
  apiClient: {
    importConversation: vi
      .fn()
      .mockResolvedValue({ conversation: { id: "conv-test" } }),
    addMessage: vi.fn().mockResolvedValue({}),
  },
}));

vi.mock("@/lib/server/pending-conversations", () => ({
  queuePendingConversation: vi.fn(),
  getPendingCount: vi.fn(() => 0),
  flushPendingConversations: vi.fn(async () => 0),
  getFlushFailures: vi.fn(() => 0),
}));

// 减少重连次数与退避时间，避免测试超时
vi.mock("@/lib/streaming-constants", () => ({
  MAX_RECONNECT_ATTEMPTS: 1,
  RECONNECT_BASE_MS: 1,
  RECONNECT_MAX_MS: 1,
  POLLING_INTERVAL_MS: 1,
  TERMINAL_STATUSES: ["completed", "failed", "cancelled"],
}));

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
    warning: vi.fn(),
    success: vi.fn(),
  },
}));

import { useChat } from "../useChat";

// ============================================================
// fetch mock
// ============================================================

const fetchMock = vi.fn();
global.fetch = fetchMock as unknown as typeof fetch;

beforeEach(() => {
  fetchMock.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ============================================================
// SSE 流辅助函数
// ============================================================

/** 创建 SSE ReadableStream，按序写入原始 SSE 行后关闭 */
function createSseStream(lines: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of lines) {
        controller.enqueue(encoder.encode(line));
      }
      controller.close();
    },
  });
}

/** 创建立即关闭的空流（模拟空 SSE body） */
function createEmptyStream(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.close();
    },
  });
}

// ============================================================
// 测试
// ============================================================

describe("CHAT-P0-OBSERVABILITY: useChat 空输出保护", () => {
  it("HTTP 200 + 空 body → 不创建空 assistant message, error 含 traceId", async () => {
    fetchMock.mockResolvedValue(
      new Response(createEmptyStream(), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    );

    const { result } = renderHook(() => useChat());

    await act(async () => {
      await result.current.sendMessage(
        "test query",
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        "trace-empty-body",
      );
    });

    // 不创建空 assistant message
    const assistantMessages = result.current.messages.filter(
      (m) => m.role === "assistant",
    );
    expect(assistantMessages.length).toBe(0);
    // error 设置且含 traceId
    expect(result.current.error).not.toBeNull();
    expect(result.current.error).toContain("响应流为空");
    expect(result.current.error).toContain("trace-empty-body");
  });

  it("SSE 无 delta（只有 [DONE]）→ 不创建空 assistant message, error 设置", async () => {
    fetchMock.mockResolvedValue(
      new Response(createSseStream(["data: [DONE]\n\n"]), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    );

    const { result } = renderHook(() => useChat());

    await act(async () => {
      await result.current.sendMessage(
        "test query",
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        "trace-no-delta",
      );
    });

    const assistantMessages = result.current.messages.filter(
      (m) => m.role === "assistant",
    );
    expect(assistantMessages.length).toBe(0);
    expect(result.current.error).not.toBeNull();
    expect(result.current.error).toContain("响应流为空");
  });

  it("JSON 非 deliverable → 不创建空 assistant message, error 含 traceId", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          error: "UNEXPECTED_JSON_RESPONSE",
          traceId: "trace-json-err",
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      ),
    );

    const { result } = renderHook(() => useChat());

    await act(async () => {
      await result.current.sendMessage(
        "test query",
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        "trace-json-req",
      );
    });

    const assistantMessages = result.current.messages.filter(
      (m) => m.role === "assistant",
    );
    expect(assistantMessages.length).toBe(0);
    expect(result.current.error).not.toBeNull();
    // error 来自 JSON body 的 message/error 字段 + traceId
    expect(result.current.error).toContain("UNEXPECTED_JSON_RESPONSE");
    expect(result.current.error).toContain("trace-json-err");
  });

  it("503 → 不创建空 assistant message, error 含 traceId", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          error: "FEATURE_DISABLED",
          message: "服务未启用",
          traceId: "trace-503",
        }),
        { status: 503, headers: { "Content-Type": "application/json" } },
      ),
    );

    const { result } = renderHook(() => useChat());

    await act(async () => {
      await result.current.sendMessage(
        "test query",
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        "trace-503-req",
      );
    });

    const assistantMessages = result.current.messages.filter(
      (m) => m.role === "assistant",
    );
    expect(assistantMessages.length).toBe(0);
    expect(result.current.error).not.toBeNull();
    // 503 错误体中的 traceId 应透传到 error 字符串
    expect(result.current.error).toContain("trace-503");
  });
});
