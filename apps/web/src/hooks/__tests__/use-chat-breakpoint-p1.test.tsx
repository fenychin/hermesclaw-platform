// @vitest-environment jsdom
/**
 * P1（2026-08-24）：useChat 流式断点保护回归测试
 *
 * 背景：投诉场景——部署/断网导致正在流式输出的 AI 回复被打断，且内容永久丢失。
 * 修复：SSE 断流、重连耗尽、轮询超时三条非正常完成路径上，先把「用户消息 + 已接收的
 *       半截回复」持久化（persistConversation → DB 写回原会话，失败则进本地队列兜底）。
 *
 * 验收标准：
 * - 流被网络错误打断且重连耗尽（无 workflowRunId 时）→ 半截回复被持久化，不丢失
 * - 持久化成功携带：用户消息 + 半截 assistant 内容
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

// ── Mock 依赖 ──

// apiClient：只 mock 持久化用到的两个方法（pending-conversations 同源 import）
vi.mock("@/lib/api-client", () => ({
  apiClient: {
    importConversation: vi.fn(),
    addMessage: vi.fn(),
  },
}));

// sse-parser：每次流尝试先累积一段文本，随即抛网络错误 → 触发 SSE 重连
vi.mock("@/lib/sse-parser", () => ({
  parseSSEStream: vi.fn(async (_reader, handlers: any) => {
    handlers.onData({ text: "已生成的部分回复" });
    throw new Error("network error: socket hang up");
  }),
}));

// sonner toast：避免 jsdom 下真实 sonner 渲染副作用
vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

import { apiClient } from "@/lib/api-client";
import { useChat } from "@/hooks/useChat";

describe("useChat · P1 流式断点保护", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // 固定 Math.random=1.0 → 重连退避 jitter = baseDelay（1,2,4,8,16,30s），可预测
    vi.spyOn(Math, "random").mockReturnValue(1.0);
    localStorage.clear();
    // 持久化成功，返回一个已建立的会话
    vi.mocked(apiClient.importConversation).mockResolvedValue({
      conversation: { id: "conv-001" },
    } as any);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  /**
   * 构造 /api/chat 的 mock 响应：
   * - ok / Content-Type: text/event-stream（走 SSE 解析分支，避开 deliverable JSON）
   * - body.getReader() 第一次调用返回单个非 '{' 字节（避开 JSON 首字节兜底分支），
   *   供 attemptStream 的 peekReader 使用（首字节非 { → fallthrough 到真实流读取）
   * - 第二次返回空 reader（实际 parseSSEStream 已被 mock，忽略 reader）
   * 每次重连 attempt 都会 fetch 一次，返回同样的失败结构。
   */
  const mockFetchFailingStream = () => {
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
                      ? { value: new Uint8Array([65 /* 'A' */]), done: false }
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
  };

  it("SSE 断流 → 重连耗尽（无 workflowRunId）时，半截回复被持久化", async () => {
    mockFetchFailingStream();

    const { result } = renderHook(() => useChat());

    await act(async () => {
      const p = result.current.sendMessage("测试问题");
      // 推进时间让 初始尝试 + 6 次重连（1+2+4+8+16+30=61s）全部触发并耗尽
      await vi.advanceTimersByTimeAsync(80_000);
      await p;
    });

    // 断点保护应调用过一次 importConversation（首次建会话）
    const calls = vi.mocked(apiClient.importConversation).mock.calls;
    expect(calls.length).toBe(1);

    const messages = calls[0][1] as Array<{ role: string; content: string }>;
    // 半截 assistant 内容被保留
    const assistant = messages.find((m) => m.role === "assistant");
    expect(assistant?.content).toContain("已生成的部分回复");
    // 用户消息一并持久化，保证上下文连续
    const user = messages.find((m) => m.role === "user");
    expect(user?.content).toBe("测试问题");
  });

  it("流被中断但后端未返回任何内容时，不产生空断点会话", async () => {
    // 让 parseSSEStream 不产生任何 text 就抛错（fullContent 为空）
    const sseParser = await import("@/lib/sse-parser");
    vi.mocked(sseParser.parseSSEStream).mockImplementation(async () => {
      throw new Error("network error: early break");
    });

    mockFetchFailingStream();

    const { result } = renderHook(() => useChat());

    await act(async () => {
      const p = result.current.sendMessage("测试问题");
      await vi.advanceTimersByTimeAsync(80_000);
      await p;
    });

    // 无半截内容 → 不应对空串创建无意义会话
    expect(vi.mocked(apiClient.importConversation)).not.toHaveBeenCalled();
  });
});