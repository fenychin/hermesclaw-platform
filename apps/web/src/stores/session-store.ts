"use client";

import { create } from "zustand";
import type { ChatMessage } from "@/types/chat";
import type { ExecutionEvent } from "@hermesclaw/event-contracts";

/** 执行事件流连接状态（§3.2 Execution Truth Source 可见性保障） */
export type EventStreamStatus =
  | "disconnected"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "fallback-polling";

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
    reset: () => void;
  };
}

export const useSessionStore = create<SessionState>((set) => ({
  sessionId: null,
  messages: [],
  executionEvents: [],
  isStreaming: false,
  eventStreamStatus: "disconnected",
  actions: {
    setSession: (sessionId) => set({ sessionId }),
    appendEvent: (event) =>
      set((state) => ({
        executionEvents: [...state.executionEvents, event],
      })),
    setEventStreamStatus: (status) => set({ eventStreamStatus: status }),
    reset: () =>
      set({
        sessionId: null,
        messages: [],
        executionEvents: [],
        isStreaming: false,
        eventStreamStatus: "disconnected",
      }),
  },
}));
