"use client";

import { useEffect, useRef } from "react";
import { useSessionStore } from "@/stores/session-store";
import type { EventStreamStatus } from "@/stores/session-store";
import type { ExecutionEvent } from "@hermesclaw/event-contracts";

// ==============================
// P0-011 修复：重连 + 心跳 + 退化轮询 + 生产环境保护
// 违反契约: AGENTS.md §3.1 ExecutionEvent 契约、§3.2 Execution Truth Source
// 参考模式: use-openclaw-stream.ts (指数退避) / intel-event-bus.ts (轮询降级)
// ==============================

// 顶层常量（禁止函数内硬编码）
const MAX_RECONNECT_ATTEMPTS = 6;
const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;
const HEARTBEAT_INTERVAL_MS = 30_000;
const HEARTBEAT_TIMEOUT_MS = 10_000;
const POLLING_INTERVAL_MS = 5_000;
const TERMINAL_STATUSES = ["completed", "failed", "cancelled"];

/** 判断 WebSocket 是否可用于当前环境 */
function shouldUseWebSocket(): { enabled: boolean; wsUrl: string | null } {
  const wsUrl = process.env.NEXT_PUBLIC_WS_URL;
  const isProd = process.env.NODE_ENV === "production";

  // 生产环境未配置 wsUrl 或指向 localhost → 跳过 WS，直接轮询
  if (isProd) {
    if (!wsUrl) return { enabled: false, wsUrl: null };
    if (wsUrl.includes("localhost") || wsUrl.includes("127.0.0.1")) {
      return { enabled: false, wsUrl: null };
    }
  }

  return { enabled: true, wsUrl: wsUrl || "ws://localhost:3000" };
}

/** 读取 session cookie 作为 WebSocket 认证令牌 */
function getSessionTokenForWs(): string | null {
  if (typeof document === "undefined") return null;
  const match = document.cookie.match(
    /(?:^|;\s*)(?:authjs\.session-token|__Secure-authjs\.session-token)=([^;]+)/,
  );
  return match ? match[1] : null;
}

export interface UseExecutionEventsOptions {
  /** workflowRunId，用于轮询降级时的状态查询 */
  workflowRunId?: string;
}

/**
 * §L.3.4：手动重试连接入口。
 *
 * UI 组件（TopBar StatusDot / Runtime 页面 ConnectionPill）在 disconnected 态
 * 可调此函数，触发所有 useExecutionEvents 实例重置 retryCount + 重新 connectWS。
 *
 * 实现原理：dispatch window 自定义事件 "hermesclaw:requestEventStreamReconnect"，
 * hook 内部 useEffect 监听此事件并递增 reconnectRequestRef.current，
 * 触发外层 useEffect 重新执行（cleanup 旧连接 + 重新 connectWS）。
 *
 * SSR-safe：服务端不派发事件。
 */
export function requestEventStreamReconnect(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("hermesclaw:requestEventStreamReconnect"));
}

export function useExecutionEvents(
  taskId: string | null,
  options: UseExecutionEventsOptions = {},
) {
  const appendEvent = useSessionStore((s) => s.actions.appendEvent);
  const setEventStreamStatus = useSessionStore(
    (s) => s.actions.setEventStreamStatus,
  );

  const { workflowRunId } = options;

  // refs 避免闭包陈旧
  const mountedRef = useRef(true);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const heartbeatTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const heartbeatTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const retryCountRef = useRef(0);
  const lastPollingTimestampRef = useRef<string | null>(null);
  // §L.3.4：手动重试连接计数器（custom event 触发时 ++，让 useEffect 重新执行 cleanup + connectWS）
  const reconnectRequestRef = useRef(0);

  // §L.3.4：监听 window 自定义事件 "hermesclaw:requestEventStreamReconnect"
  // 触发时让外层 useEffect 重新执行：retryCountRef 清零 + 重新 connectWS
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handler = () => {
      // 静默递增，让依赖数组感知
      reconnectRequestRef.current += 1;
      // 强制 setState 触发重渲染（保持兼容 React 19 自动批处理）
      setEventStreamStatus("reconnecting");
    };
    window.addEventListener("hermesclaw:requestEventStreamReconnect", handler);
    return () => {
      window.removeEventListener("hermesclaw:requestEventStreamReconnect", handler);
    };
  }, [setEventStreamStatus]);

  useEffect(() => {
    mountedRef.current = true;
    // §L.3.4：如果是重连请求触发，重置 retryCountRef（让 scheduleReconnect 重新可调度）
    if (reconnectRequestRef.current > 0) {
      retryCountRef.current = 0;
      // 立即重置状态为 reconnecting（让 UI 显示中间态）
      setEventStreamStatus("reconnecting");
    }

    if (!taskId) {
      // §L.15：不在 Agent 会话页面时让出控制权给 useOpenClawStream，
      // —— OpenClaw 真实 SSE 流自行 publishStatus；本 hook 不覆盖 session-store
      return
    }

    const setStatus = (status: EventStreamStatus) => {
      if (mountedRef.current) {
        setEventStreamStatus(status);
      }
    };

    /** 清理所有定时器与 WS 连接 */
    const cleanup = () => {
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (heartbeatTimerRef.current) {
        clearInterval(heartbeatTimerRef.current);
        heartbeatTimerRef.current = null;
      }
      if (heartbeatTimeoutRef.current) {
        clearTimeout(heartbeatTimeoutRef.current);
        heartbeatTimeoutRef.current = null;
      }
      if (pollingTimerRef.current) {
        clearInterval(pollingTimerRef.current);
        pollingTimerRef.current = null;
      }
      if (wsRef.current) {
        wsRef.current.onopen = null;
        wsRef.current.onmessage = null;
        wsRef.current.onerror = null;
        wsRef.current.onclose = null;
        try {
          wsRef.current.close();
        } catch {
          // 忽略已关闭的连接
        }
        wsRef.current = null;
      }
    };

    /** 退化到 HTTP 轮询（AGENTS.md §3.2 保障执行真相可见性） */
    const fallbackToPolling = () => {
      if (!mountedRef.current) return;

      console.warn(
        `[useExecutionEvents] WS 重连 ${MAX_RECONNECT_ATTEMPTS} 次失败，降级到 HTTP 轮询模式`,
      );

      // 清理 WS 资源：先解除事件处理程序，再关闭连接，避免 onclose 覆盖状态
      if (wsRef.current) {
        wsRef.current.onopen = null;
        wsRef.current.onmessage = null;
        wsRef.current.onerror = null;
        wsRef.current.onclose = null;
        try {
          wsRef.current.close();
        } catch {
          // 忽略
        }
        wsRef.current = null;
      }

      setStatus("fallback-polling");

      // 无 workflowRunId 则无法轮询
      if (!workflowRunId) return;

      const poll = async () => {
        if (!mountedRef.current) return;

        try {
          const res = await fetch(
            `/api/workflow-runs/${workflowRunId}/status`,
          );
          if (!res.ok) return;
          const json = await res.json();
          const data = json?.data;
          if (!data) return;

          // 终态时停止轮询
          if (
            data.status &&
            TERMINAL_STATUSES.includes(String(data.status).toLowerCase())
          ) {
            if (pollingTimerRef.current) {
              clearInterval(pollingTimerRef.current);
              pollingTimerRef.current = null;
            }
            setStatus("disconnected");
            return;
          }

          // 将轮询快照转为 ExecutionEvent 写入 store
          const snapshotTs =
            data.completedAt || data.updatedAt || new Date().toISOString();
          if (snapshotTs !== lastPollingTimestampRef.current) {
            lastPollingTimestampRef.current = snapshotTs;
            const pollEvent: ExecutionEvent = {
              eventId: `poll_${workflowRunId}_${Date.now()}`,
              taskId: taskId || "",
              workflowRunId,
              runtimeId: "polling-fallback",
              eventType: "run.progress",
              status: "progress",
              timestamp: new Date(snapshotTs).toISOString(),
              payload: {
                status: data.status,
                progress: data.progress,
                currentNodeId: data.currentNodeId,
                steps: data.steps,
                source: "polling-fallback",
              },
              version: "1.0.0",
            };
            appendEvent(pollEvent);
          }
        } catch {
          // 轮询失败静默，下一轮重试
        }
      };

      // 立即执行一次，然后定时轮询
      poll();
      pollingTimerRef.current = setInterval(poll, POLLING_INTERVAL_MS);
    };

    /** 指数退避 + 抖动重连 */
    const scheduleReconnect = () => {
      if (!mountedRef.current) return;

      if (retryCountRef.current >= MAX_RECONNECT_ATTEMPTS) {
        // 重连次数耗尽 → 降级轮询
        fallbackToPolling();
        return;
      }

      retryCountRef.current += 1;
      const delay = Math.min(
        RECONNECT_BASE_MS * 2 ** (retryCountRef.current - 1),
        RECONNECT_MAX_MS,
      );
      // ±25% 抖动，避免雷群效应
      const jitter = delay * (0.75 + Math.random() * 0.5);

      setStatus("reconnecting");
      reconnectTimerRef.current = setTimeout(() => {
        reconnectTimerRef.current = null;
        if (!mountedRef.current) return;
        connectWS();
      }, jitter);
    };

    /** 启动心跳 ping-pong 检测半开连接 */
    const startHeartbeat = () => {
      if (heartbeatTimerRef.current) clearInterval(heartbeatTimerRef.current);

      heartbeatTimerRef.current = setInterval(() => {
        if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN)
          return;

        // 发送 ping（使用文本协议，服务端可回应 pong）
        try {
          wsRef.current.send(JSON.stringify({ type: "ping", ts: Date.now() }));
        } catch {
          // 发送失败说明连接已断
          scheduleReconnect();
          return;
        }

        // 等待 pong 超时则判定连接已死
        if (heartbeatTimeoutRef.current)
          clearTimeout(heartbeatTimeoutRef.current);
        heartbeatTimeoutRef.current = setTimeout(() => {
          // 心跳超时 → 主动关闭并重连（使用 4000 避免被 code=1000 正常关闭逻辑拦截）
          if (wsRef.current) {
            // 先解除 onclose 以手动触发重连，避免 close() 的默认 code=1000 覆盖状态
            const onCloseHandler = wsRef.current.onclose;
            wsRef.current.onclose = null;
            try {
              wsRef.current.close(4000, "heartbeat timeout");
            } catch {
              // 忽略
            }
            // 手动触发重连（使用 call 确保 this 上下文正确）
            if (onCloseHandler) {
              onCloseHandler.call(
                wsRef.current,
                new CloseEvent("close", {
                  code: 4000,
                  reason: "heartbeat timeout",
                }),
              );
            }
          }
        }, HEARTBEAT_TIMEOUT_MS);
      }, HEARTBEAT_INTERVAL_MS);
    };

    /** 建立 WebSocket 连接 */
    const connectWS = () => {
      if (!mountedRef.current || !taskId) return;

      const { enabled, wsUrl } = shouldUseWebSocket();
      if (!enabled || !wsUrl) {
        // 生产环境未配置 WS 或 WS 不可用 → 直接降级轮询
        fallbackToPolling();
        return;
      }

      setStatus("connecting");

      let ws: WebSocket;
      try {
        // 安全：附加 session token 作为查询参数，WS 服务端须校验此 token
        const token = getSessionTokenForWs();
        const tokenParam = token ? `?token=${encodeURIComponent(token)}` : "";
        ws = new WebSocket(`${wsUrl}/ws/tasks/${taskId}/events${tokenParam}`);
      } catch (err) {
        console.error("[useExecutionEvents] WebSocket 创建失败:", err);
        scheduleReconnect();
        return;
      }

      wsRef.current = ws;

      ws.onopen = () => {
        if (!mountedRef.current) return;
        // 连接成功 → 重置重试计数
        retryCountRef.current = 0;
        setStatus("connected");
        startHeartbeat();
      };

      ws.onmessage = (msg) => {
        if (!mountedRef.current) return;

        // 收到任何消息 → 清除心跳超时
        if (heartbeatTimeoutRef.current) {
          clearTimeout(heartbeatTimeoutRef.current);
          heartbeatTimeoutRef.current = null;
        }

        try {
          const parsed = JSON.parse(msg.data);
          // 忽略 pong 响应
          if (parsed.type === "pong") return;

          const event: ExecutionEvent = parsed;
          // ✅ 只写入 store，不做任何业务判断与重试策略决策
          appendEvent(event);
        } catch {
          // 非法 JSON 静默丢弃
        }
      };

      ws.onerror = (err) => {
        if (!mountedRef.current) return;
        console.error("[useExecutionEvents] WS error", err);
      };

      ws.onclose = (ev) => {
        if (!mountedRef.current) return;

        // 停止心跳
        if (heartbeatTimerRef.current) {
          clearInterval(heartbeatTimerRef.current);
          heartbeatTimerRef.current = null;
        }
        if (heartbeatTimeoutRef.current) {
          clearTimeout(heartbeatTimeoutRef.current);
          heartbeatTimeoutRef.current = null;
        }

        // 正常关闭（code 1000）且非用户主动关闭 → 可能是服务端正常结束
        if (ev.code === 1000) {
          setStatus("disconnected");
          return;
        }

        // 异常关闭 → 尝试重连
        scheduleReconnect();
      };
    };

    connectWS();

    return () => {
      mountedRef.current = false;
      cleanup();
    };
  }, [taskId, workflowRunId, appendEvent, setEventStreamStatus, reconnectRequestRef.current]);
}
