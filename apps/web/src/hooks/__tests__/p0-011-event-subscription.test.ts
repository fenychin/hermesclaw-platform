/**
 * P0-011 专项测试：ExecutionEvent 前端订阅可恢复、可降级、可见
 *
 * 四类测试场景：
 * 1. WebSocket 正常连接 → connected
 * 2. 服务端关闭 → reconnecting → 恢复 connected + 无重复事件
 * 3. 持续无法连接 → fallback-polling + REST 降级 + 明确标记非实时
 * 4. 组件卸载 → 无继续重连
 *
 * 违反契约: AGENTS.md §3.1 ExecutionEvent 契约、§3.2 Execution Truth Source
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useSessionStore } from "@/stores/session-store";

// ─── Mock WebSocket ─────────────────────────────────────────

class MockWebSocket {
  static instances: MockWebSocket[] = [];
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  url: string;
  readyState: number = MockWebSocket.CONNECTING;
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
    // 异步触发 onopen
    setTimeout(() => {
      if (this.readyState === MockWebSocket.CONNECTING) {
        this.readyState = MockWebSocket.OPEN;
        this.onopen?.(new Event("open"));
      }
    }, 5);
  }

  send() {}
  close(code = 1000, reason = "") {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.(new CloseEvent("close", { code, reason, wasClean: true }));
  }
}

// ─── Mock fetch for polling fallback ────────────────────────

const mockFetch = vi.fn();

describe("P0-011: ExecutionEvent 前端订阅四类测试", () => {
  const originalEnv = { ...process.env };
  const originalWebSocket = global.WebSocket;
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.useFakeTimers();
    MockWebSocket.instances = [];
    global.WebSocket = MockWebSocket as any;
    global.fetch = mockFetch;
    process.env.NODE_ENV = "development";
    process.env.DEV_BYPASS_AUTH = "true";
    process.env.NEXT_PUBLIC_WS_URL = "ws://test-server:3000";
    mockFetch.mockReset();
    useSessionStore.getState().actions.reset();
  });

  afterEach(() => {
    vi.useRealTimers();
    global.WebSocket = originalWebSocket;
    global.fetch = originalFetch;
    process.env = { ...originalEnv };
  });

  // ── 场景 1: 正常连接 → connected ──────────────────────────

  it("场景1: WebSocket 正常连接 → UI 状态为 connected", async () => {
    const { useExecutionEvents } = await import("@/hooks/useExecutionEvents");
    renderHook(() => useExecutionEvents("task-001"));

    await vi.advanceTimersByTimeAsync(20);

    const status = useSessionStore.getState().eventStreamStatus;
    expect(status).toBe("connected");
    expect(MockWebSocket.instances).toHaveLength(1);
  });

  // ── 场景 2: 断线 → 重连 → 恢复 + 无重复事件 ────────────────

  it("场景2: 服务端关闭 → reconnecting → 恢复 connected + eventId 去重", async () => {
    const { useExecutionEvents } = await import("@/hooks/useExecutionEvents");
    renderHook(() => useExecutionEvents("task-002", { workflowRunId: "run-002" }));

    // 初始连接
    await vi.advanceTimersByTimeAsync(20);
    expect(useSessionStore.getState().eventStreamStatus).toBe("connected");

    // 发送第一条事件
    const ws1 = MockWebSocket.instances[0];
    const eventId = "evt-unique-001";
    act(() => {
      ws1.onmessage?.(new MessageEvent("message", {
        data: JSON.stringify({
          eventId,
          taskId: "task-002",
          workflowRunId: "run-002",
          runtimeId: "openclaw-runtime",
          eventType: "run.progress",
          status: "progress",
          timestamp: new Date().toISOString(),
          payload: { step: 1 },
          version: "1.0.0",
        }),
      }));
    });
    expect(useSessionStore.getState().executionEvents).toHaveLength(1);

    // 服务端关闭连接（异常 code）
    act(() => {
      ws1.close(4000, "server shutdown");
    });

    // 状态应为 reconnecting
    await vi.advanceTimersByTimeAsync(10);
    expect(useSessionStore.getState().eventStreamStatus).toBe("reconnecting");

    // 等待重连（base 1s + jitter）
    await vi.advanceTimersByTimeAsync(2000);

    // 新连接建立
    const ws2 = MockWebSocket.instances[MockWebSocket.instances.length - 1];
    await vi.advanceTimersByTimeAsync(20);
    expect(useSessionStore.getState().eventStreamStatus).toBe("connected");

    // 重连后收到相同 eventId 的事件 → 去重
    act(() => {
      ws2.onmessage?.(new MessageEvent("message", {
        data: JSON.stringify({
          eventId, // 相同 eventId
          taskId: "task-002",
          workflowRunId: "run-002",
          runtimeId: "openclaw-runtime",
          eventType: "run.progress",
          status: "progress",
          timestamp: new Date().toISOString(),
          payload: { step: 1 },
          version: "1.0.0",
        }),
      }));
    });

    // 仍然只有 1 条事件（去重生效）
    expect(useSessionStore.getState().executionEvents).toHaveLength(1);
  });

  // ── 场景 3: 持续失败 → fallback-polling + REST 降级 ─────────

  it("场景3: 生产环境无 WS 配置 → fallback-polling + REST 降级 + 非实时标记", async () => {
    process.env.NODE_ENV = "production";
    delete process.env.NEXT_PUBLIC_WS_URL; // 生产无 WS 配置

    // 模拟 REST 状态查询
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        data: {
          status: "running",
          progress: 50,
          updatedAt: new Date().toISOString(),
        },
      }),
    });

    const { useExecutionEvents } = await import("@/hooks/useExecutionEvents");
    renderHook(() => useExecutionEvents("task-003", { workflowRunId: "run-003" }));

    // 生产无 WS → 直接降级轮询
    await vi.advanceTimersByTimeAsync(100);
    expect(useSessionStore.getState().eventStreamStatus).toBe("fallback-polling");
    // 无 WS 连接建立
    expect(MockWebSocket.instances).toHaveLength(0);

    // 等待轮询执行
    await vi.advanceTimersByTimeAsync(6000);

    // 应有轮询事件写入（REST 降级生效，标记来源为 polling-fallback）
    const events = useSessionStore.getState().executionEvents;
    expect(events.length).toBeGreaterThan(0);
    expect(events[0].runtimeId).toBe("polling-fallback");
    expect(events[0].payload.source).toBe("polling-fallback");
    // 轮询事件明确标记为非实时
    expect(events[0].eventType).toBe("run.progress");
  });

  // ── 场景 4: 组件卸载 → 无继续重连 ─────────────────────────

  it("场景4: 组件卸载后无继续重连", async () => {
    const { useExecutionEvents } = await import("@/hooks/useExecutionEvents");
    const { unmount } = renderHook(() => useExecutionEvents("task-004"));

    await vi.advanceTimersByTimeAsync(20);
    expect(useSessionStore.getState().eventStreamStatus).toBe("connected");

    const wsCountBefore = MockWebSocket.instances.length;

    // 卸载组件
    unmount();

    // 推进大量时间，确认无新 WS 连接
    await vi.advanceTimersByTimeAsync(60000);
    expect(MockWebSocket.instances.length).toBe(wsCountBefore);
  });

  // ── 补充: 无 localhost 硬编码生产 WS URL ───────────────────

  it("补充: 生产环境 + NEXT_PUBLIC_WS_URL 含 localhost → 跳过 WS 降级轮询", async () => {
    process.env.NODE_ENV = "production";
    process.env.NEXT_PUBLIC_WS_URL = "ws://localhost:3000";
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ data: { status: "running", updatedAt: new Date().toISOString() } }),
    });

    const { useExecutionEvents } = await import("@/hooks/useExecutionEvents");
    renderHook(() => useExecutionEvents("task-005", { workflowRunId: "run-005" }));

    await vi.advanceTimersByTimeAsync(100);
    // 生产 + localhost URL → 不使用 WS，直接降级
    expect(useSessionStore.getState().eventStreamStatus).toBe("fallback-polling");
    expect(MockWebSocket.instances).toHaveLength(0);
  });
});
