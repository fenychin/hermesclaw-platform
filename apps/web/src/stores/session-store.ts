"use client";

import { create } from "zustand";
import type { ChatMessage } from "@/types/chat";
import type { ExecutionEvent } from "@orrix/agent-os/event-contracts";

/**
 * executionEvents 环形缓冲上限：只保留最近 N 条。
 * 防止长会话期间执行事件无界累积，拖慢 execution-event-stream 的渲染与去重。
 */
const MAX_EXECUTION_EVENTS = 300;

/** 执行事件流连接状态（§3.2 Execution Truth Source 可见性保障） */
export type EventStreamStatus =
  | "disconnected"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "fallback-polling"
  /** §L.15：用户不在 Agent 会话页面，全局流无关，灰色显示（无红点） */
  | "idle";

interface SessionState {
  sessionId: string | null;
  messages: ChatMessage[];
  executionEvents: ExecutionEvent[];
  isStreaming: boolean;
  /** §3.2 执行事件流连接状态（P0-011 修复） */
  eventStreamStatus: EventStreamStatus;
  actions: {
    setSession: (sessionId: string) => void;
    appendEvent: (event: ExecutionEvent) => void;
    setEventStreamStatus: (status: EventStreamStatus) => void;
    /** G3 横幅：当前对话是否正在生成回复（由 chat 页发布 combinedIsStreaming） */
    setIsStreaming: (streaming: boolean) => void;
    reset: () => void;
  };
}

export const useSessionStore = create<SessionState>((set) => {
  /**
   * O(1) 去重索引（store 实例闭包，不进 state —— 不改变对外形状）。
   * 只登记 executionEvents 环形窗口内仍在生效的 eventId：
   * 新事件 O(1) 判重；窗口逐出最旧事件时同步删除，保证索引同样有界。
   */
  const seenEventIds = new Set<string>();

  return {
    sessionId: null,
    messages: [],
    executionEvents: [],
    isStreaming: false,
    // §L.15：默认 idle（未在 Agent 会话页面），避免误显示红色"已断开"
    eventStreamStatus: "idle",
    actions: {
      setSession: (sessionId) => set({ sessionId }),
      appendEvent: (event) =>
        set((state) => {
          // P0-011: 以 eventId 去重（Set O(1)），防止 WS 重连后重复事件污染流。
          // 命中时做一次线性复核：兼容测试/调试通过 setState 直接重置数组导致索引失步的场景。
          if (seenEventIds.has(event.eventId)) {
            const stillInWindow = state.executionEvents.some(
              (e) => e.eventId === event.eventId,
            );
            if (stillInWindow) return state;
            // 索引过期（数组已被外部重置）：清理该 id 后按新事件追加
            seenEventIds.delete(event.eventId);
          }
          seenEventIds.add(event.eventId);

          // 不可变更新 + 有界环形缓冲：超限时丢弃最旧事件（slice 保留尾部）并同步索引
          const next = [...state.executionEvents, event];
          const overflow = next.length - MAX_EXECUTION_EVENTS;
          if (overflow > 0) {
            for (let i = 0; i < overflow; i++) {
              seenEventIds.delete(next[i].eventId);
            }
            return { executionEvents: next.slice(overflow) };
          }
          return { executionEvents: next };
        }),
      setEventStreamStatus: (status) => set({ eventStreamStatus: status }),
      setIsStreaming: (streaming) => set({ isStreaming: streaming }),
      reset: () => {
        seenEventIds.clear();
        set({
          sessionId: null,
          messages: [],
          executionEvents: [],
          isStreaming: false,
          eventStreamStatus: "idle",
        });
      },
    },
  };
});
