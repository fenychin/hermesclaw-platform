"use client";

import { create } from "zustand";
import type { ChatMessage } from "@/types/chat";
import type { ExecutionEvent } from "@orrix/agent-os/event-contracts";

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

export const useSessionStore = create<SessionState>((set) => ({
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
        // P0-011: 以 eventId 去重，防止 WS 重连后重复事件污染流
        if (state.executionEvents.some((e) => e.eventId === event.eventId)) {
          return state;
        }
        return {
          executionEvents: [...state.executionEvents, event],
        };
      }),
    setEventStreamStatus: (status) => set({ eventStreamStatus: status }),
    setIsStreaming: (streaming) => set({ isStreaming: streaming }),
    reset: () =>
      set({
        sessionId: null,
        messages: [],
        executionEvents: [],
        isStreaming: false,
        eventStreamStatus: "idle",
      }),
  },
}));
