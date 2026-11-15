// @vitest-environment jsdom
/**
 * 对话透明化回归测试（2026-11-08）
 *
 * 红线：
 * 1. reasoning 帧在流结束后不得丢弃 —— 完成消息必须保留 reasoning（可用于 ThinkingBlock 回放）；
 * 2. reasoning 与正文同帧到达时，正文正常累积、消息正常落定；
 * 3. 历史/持久化路径不因新增 reasoning 字段崩溃。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

vi.mock("@/lib/api-client", () => ({
  apiClient: {
    importConversation: vi.fn(),
    addMessage: vi.fn(),
  },
}));

vi.mock("@/lib/sse-parser", () => ({
  parseSSEStream: vi.fn(async (_reader, handlers: any) => {
    // 模拟推理模型：先到 reasoning，再到正文
    handlers.onData({ reasoning: "先分析问题，再给出结论。" });
    handlers.onData({ text: "这是最终答复。" });
  }),
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

import { apiClient } from "@/lib/api-client";
import { useChat } from "@/hooks/useChat";

function mockSseFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "text/event-stream" },
      clone: () => ({
        headers: { get: () => "text/event-stream" },
        json: async () => null,
      }),
      body: {
        getReader: (() => {
          let call = 0;
          return () => {
            call += 1;
            if (call === 1) {
              let read = 0;
              return {
                read: async () =>
                  read++ === 0
                    ? { value: new Uint8Array([100 /* 'd' */]), done: false }
                    : { value: undefined, done: true },
                releaseLock: vi.fn(),
                cancel: vi.fn(),
              };
            }
            return {
              read: async () => ({ value: undefined, done: true }),
              releaseLock: vi.fn(),
              cancel: vi.fn(),
            };
          };
        })(),
      },
    })),
  );
}

describe("useChat · 对话透明化", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.mocked(apiClient.importConversation).mockResolvedValue({
      conversation: { id: "conv-001" },
    } as any);
    vi.mocked(apiClient.addMessage).mockResolvedValue({ message: {} } as any);
    mockSseFetch();
    // jsdom 无 RAF 时 scheduleStreamingFlush 会提前返回；补一个同步实现
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it("流结束后完成消息保留 reasoning，正文正常落定", async () => {
    const { result } = renderHook(() => useChat());

    await act(async () => {
      await result.current.sendMessage("解释一下这个问题");
    });

    const assistant = result.current.messages.find((m) => m.role === "assistant");
    expect(assistant).toBeTruthy();
    expect(assistant?.content).toBe("这是最终答复。");
    // 关键红线：reasoning 不能再被 clearStreamingState 丢弃
    expect(assistant?.reasoning).toBe("先分析问题，再给出结论。");
  });
});
