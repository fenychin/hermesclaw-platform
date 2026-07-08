/**
 * P0-011 回归测试：useExecutionEvents WebSocket 重连 + 心跳 + 轮询降级
 *
 * 验收标准:
 * - WebSocket 断开后自动重连
 * - 重连采用指数退避
 * - 心跳 / ping-pong 检测半开连接
 * - 断流期间退化到 HTTP 轮询
 * - UI 明确展示 eventStreamStatus
 * - 生产环境未配置 wsUrl 时不直连 localhost
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook } from "@testing-library/react";
import { useExecutionEvents } from "@/hooks/useExecutionEvents";
import { useSessionStore } from "@/stores/session-store";

// Mock WebSocket
class MockWebSocket {
  static instances: MockWebSocket[] = [];
  static OPEN = 1;
  static CLOSED = 3;
  /** 设置为 true 时，新连接不触发 onopen，而是立即触发 onerror + onclose(1006) */
  static shouldFail = false;

  url: string;
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  readyState = MockWebSocket.OPEN;
  sentMessages: string[] = [];

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
    // 异步触发 onopen 或模拟连接失败
    setTimeout(() => {
      if (MockWebSocket.shouldFail) {
        this.readyState = MockWebSocket.CLOSED;
        if (this.onerror) this.onerror(new Event("error"));
        if (this.onclose) this.onclose(new CloseEvent("close", { code: 1006, reason: "connection refused" }));
      } else {
        if (this.onopen) {
          this.readyState = MockWebSocket.OPEN;
          this.onopen(new Event("open"));
        }
      }
    }, 0);
  }

  send(data: string) {
    this.sentMessages.push(data);
  }

  close(code = 1000, reason?: string) {
    this.readyState = MockWebSocket.CLOSED;
    if (this.onclose) {
      this.onclose(new CloseEvent("close", { code, reason }));
    }
  }

  // 测试辅助：模拟服务端推送消息
  emitMessage(data: unknown) {
    if (this.onmessage) {
      this.onmessage(new MessageEvent("message", { data: JSON.stringify(data) }));
    }
  }

  // 测试辅助：模拟错误
  emitError() {
    this.readyState = MockWebSocket.CLOSED;
    if (this.onerror) {
      this.onerror(new Event("error"));
    }
  }

  static reset() {
    MockWebSocket.instances = [];
    MockWebSocket.shouldFail = false;
  }

  static lastInstance(): MockWebSocket | undefined {
    return MockWebSocket.instances[MockWebSocket.instances.length - 1];
  }
}

// Mock global WebSocket
vi.stubGlobal("WebSocket", MockWebSocket);

// Mock fetch for polling fallback
const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

describe("useExecutionEvents (P0-011)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    MockWebSocket.reset();
    mockFetch.mockReset();
    // 重置 store
    useSessionStore.setState({
      sessionId: null,
      messages: [],
      executionEvents: [],
      isStreaming: false,
      eventStreamStatus: "disconnected",
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("taskId 为 null 时不建立连接，状态为 disconnected", () => {
    renderHook(() => useExecutionEvents(null));

    const status = useSessionStore.getState().eventStreamStatus;
    expect(status).toBe("disconnected");
    expect(MockWebSocket.instances).toHaveLength(0);
  });

  it("taskId 存在时建立 WebSocket 连接，状态转为 connected", async () => {
    renderHook(() => useExecutionEvents("task-123"));

    // 等待 onopen 触发
    await vi.advanceTimersByTimeAsync(10);

    const status = useSessionStore.getState().eventStreamStatus;
    expect(status).toBe("connected");
    expect(MockWebSocket.instances).toHaveLength(1);
    expect(MockWebSocket.instances[0].url).toContain("task-123");
  });

  it("收到 WS 消息时写入 sessionStore.executionEvents", async () => {
    renderHook(() => useExecutionEvents("task-123"));
    await vi.advanceTimersByTimeAsync(10);

    const ws = MockWebSocket.lastInstance()!;
    const testEvent = {
      eventId: "evt-1",
      taskId: "task-123",
      workflowRunId: "run-1",
      runtimeId: "test",
      eventType: "run.started",
      status: "started",
      timestamp: new Date().toISOString(),
      payload: {},
      version: "1.0.0",
    };

    ws.emitMessage(testEvent);

    const events = useSessionStore.getState().executionEvents;
    expect(events).toHaveLength(1);
    expect(events[0].eventId).toBe("evt-1");
  });

  it("WS 异常关闭后自动重连（指数退避）", async () => {
    renderHook(() => useExecutionEvents("task-123"));
    await vi.advanceTimersByTimeAsync(10);

    expect(useSessionStore.getState().eventStreamStatus).toBe("connected");

    // 模拟异常关闭
    const ws = MockWebSocket.lastInstance()!;
    ws.close(1006, "abnormal closure");

    // 状态转为 reconnecting
    expect(useSessionStore.getState().eventStreamStatus).toBe("reconnecting");

    // 第一次重连：~1s * 抖动
    await vi.advanceTimersByTimeAsync(2_000);
    // 应该创建了第二个 WS 实例
    expect(MockWebSocket.instances.length).toBeGreaterThanOrEqual(2);
  });

  it("重连次数耗尽后降级到 HTTP 轮询", async () => {
    // 初始连接成功
    renderHook(() =>
      useExecutionEvents("task-123", { workflowRunId: "run-456" }),
    );
    await vi.advanceTimersByTimeAsync(10);

    expect(useSessionStore.getState().eventStreamStatus).toBe("connected");

    // 设置后续 WS 连接全部失败
    MockWebSocket.shouldFail = true;

    // 触发初始连接关闭 → 进入重连循环（6 次全部失败）
    MockWebSocket.instances[0].close(1006, "abnormal");

    // 推进足够时间让 6 次重连全部尝试并耗尽
    // 退避序列：1s, 2s, 4s, 8s, 16s, 30s → 总计约 61s
    // 加上每次连接的 setTimeout(0) 延迟
    await vi.advanceTimersByTimeAsync(120_000);

    // 应该已降级到轮询模式
    expect(useSessionStore.getState().eventStreamStatus).toBe("fallback-polling");

    // fetch 应被调用（轮询 /api/workflow-runs/run-456/status）
    expect(mockFetch).toHaveBeenCalledWith("/api/workflow-runs/run-456/status");
  });

  it("轮询降级收到终态时停止轮询", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: {
          status: "completed",
          progress: 100,
          completedAt: "2026-07-08T10:00:00Z",
        },
      }),
    });

    renderHook(() =>
      useExecutionEvents("task-123", { workflowRunId: "run-456" }),
    );
    await vi.advanceTimersByTimeAsync(10);

    // 设置后续连接失败，触发轮询降级
    MockWebSocket.shouldFail = true;
    MockWebSocket.instances[0].close(1006, "abnormal");
    await vi.advanceTimersByTimeAsync(120_000);

    // 等待轮询执行
    await vi.advanceTimersByTimeAsync(6_000);

    // 终态后状态应转为 disconnected
    expect(useSessionStore.getState().eventStreamStatus).toBe("disconnected");
  });

  it("心跳 ping-pong 检测半开连接", async () => {
    // 固定 Math.random 使抖动可预测（jitter = delay * 1.0 = delay 本身）
    vi.spyOn(Math, "random").mockReturnValue(1.0);

    renderHook(() => useExecutionEvents("task-123"));
    await vi.advanceTimersByTimeAsync(10);

    const ws = MockWebSocket.lastInstance()!;
    expect(useSessionStore.getState().eventStreamStatus).toBe("connected");

    const initialWsCount = MockWebSocket.instances.length;

    // 推进 30s 触发心跳
    await vi.advanceTimersByTimeAsync(31_000);

    // 应发送了 ping
    const pingMsg = ws.sentMessages.find((m) => m.includes('"type":"ping"'));
    expect(pingMsg).toBeDefined();

    // 推进刚好触发心跳超时（HEARTBEAT_TIMEOUT_MS = 10_000）
    // 但不触发重连退避（jitter=1250ms with Math.random=1.0）
    await vi.advanceTimersByTimeAsync(10_100);

    // 心跳超时 → 主动关闭 → 状态不再为 connected
    const status = useSessionStore.getState().eventStreamStatus;
    expect(status).not.toBe("connected");

    // 推进足够时间让重连触发
    await vi.advanceTimersByTimeAsync(2_000);

    // 应创建了新的 WS 实例（重连成功）
    expect(MockWebSocket.instances.length).toBeGreaterThan(initialWsCount);
  });

  it("收到 pong 响应不触发重连", async () => {
    renderHook(() => useExecutionEvents("task-123"));
    await vi.advanceTimersByTimeAsync(10);

    const ws = MockWebSocket.lastInstance()!;

    // 触发心跳
    await vi.advanceTimersByTimeAsync(31_000);

    // 服务端回应 pong
    ws.emitMessage({ type: "pong" });

    // 推进心跳超时时间
    await vi.advanceTimersByTimeAsync(11_000);

    // pong 清除了超时，不应重连（仍然 connected）
    // 注意：第二次心跳可能再次触发，但在 30s 周期内
    const wsCount = MockWebSocket.instances.length;
    expect(wsCount).toBe(1); // 仍然只有一个 WS 实例
  });

  it("卸载组件时清理所有定时器和 WS 连接", async () => {
    const { unmount } = renderHook(() => useExecutionEvents("task-123"));
    await vi.advanceTimersByTimeAsync(10);

    expect(MockWebSocket.instances).toHaveLength(1);
    expect(MockWebSocket.instances[0].readyState).toBe(MockWebSocket.OPEN);

    unmount();

    // WS 应被关闭
    expect(MockWebSocket.instances[0].readyState).toBe(MockWebSocket.CLOSED);

    // 推进时间不应创建新连接
    const countAfter = MockWebSocket.instances.length;
    await vi.advanceTimersByTimeAsync(35_000);
    expect(MockWebSocket.instances.length).toBe(countAfter);
  });

  it("生产环境未配置 NEXT_PUBLIC_WS_URL 时直接降级轮询", async () => {
    const originalEnv = process.env.NODE_ENV;
    const originalWsUrl = process.env.NEXT_PUBLIC_WS_URL;
    process.env.NODE_ENV = "production";
    delete process.env.NEXT_PUBLIC_WS_URL;

    renderHook(() =>
      useExecutionEvents("task-123", { workflowRunId: "run-456" }),
    );
    await vi.advanceTimersByTimeAsync(10);

    // 不应创建任何 WS 连接
    expect(MockWebSocket.instances).toHaveLength(0);

    // 应直接进入轮询模式
    expect(useSessionStore.getState().eventStreamStatus).toBe(
      "fallback-polling",
    );

    process.env.NODE_ENV = originalEnv;
    if (originalWsUrl) process.env.NEXT_PUBLIC_WS_URL = originalWsUrl;
  });

  it("生产环境 wsUrl 指向 localhost 时直接降级轮询", async () => {
    const originalEnv = process.env.NODE_ENV;
    const originalWsUrl = process.env.NEXT_PUBLIC_WS_URL;
    process.env.NODE_ENV = "production";
    process.env.NEXT_PUBLIC_WS_URL = "ws://localhost:3000";

    renderHook(() =>
      useExecutionEvents("task-123", { workflowRunId: "run-456" }),
    );
    await vi.advanceTimersByTimeAsync(10);

    expect(MockWebSocket.instances).toHaveLength(0);
    expect(useSessionStore.getState().eventStreamStatus).toBe(
      "fallback-polling",
    );

    process.env.NODE_ENV = originalEnv;
    if (originalWsUrl) process.env.NEXT_PUBLIC_WS_URL = originalWsUrl;
    else delete process.env.NEXT_PUBLIC_WS_URL;
  });

  it("正常关闭 (code 1000) 不触发重连", async () => {
    renderHook(() => useExecutionEvents("task-123"));
    await vi.advanceTimersByTimeAsync(10);

    const ws = MockWebSocket.lastInstance()!;
    ws.close(1000, "normal");

    expect(useSessionStore.getState().eventStreamStatus).toBe("disconnected");

    // 推进时间不应创建新连接
    await vi.advanceTimersByTimeAsync(35_000);
    expect(MockWebSocket.instances.length).toBe(1);
  });

  it("非法 JSON 消息静默丢弃，不抛错", async () => {
    renderHook(() => useExecutionEvents("task-123"));
    await vi.advanceTimersByTimeAsync(10);

    const ws = MockWebSocket.lastInstance()!;

    expect(() => {
      if (ws.onmessage) {
        ws.onmessage(new MessageEvent("message", { data: "not-json" }));
      }
    }).not.toThrow();

    // 不应写入任何 event
    expect(useSessionStore.getState().executionEvents).toHaveLength(0);
  });
});
