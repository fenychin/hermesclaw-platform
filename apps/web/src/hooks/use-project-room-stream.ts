"use client";

/**
 * 项目房间实时流 Hook（2026-10-18 M1 项目空间 IM 群聊）
 *
 * 订阅 /api/projects/[id]/chat/stream（命名事件 SSE）：
 * - room.snapshot          首帧快照（房间最近消息）
 * - room.message.created   新消息（真人 / Agent / 渠道客户）
 * - room.agent.thinking    Agent 思考流（节流增量；done=true 结束）
 * - room.takeover.changed  客服接管状态变更（M4）
 *
 * 稳定性（对齐 use-runtime-instances-sse 范式）：
 * - 指数退避重连（1s 起、上限 15s）
 * - 连续失败超阈值 → 降级 HTTP 轮询（2s，?since= 增量）保证消息不丢
 * - SSE 恢复后自动切回事件流
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { fetchWithWorkspace } from "@/lib/api-client";

export interface RoomMessage {
  messageId: string;
  conversationId: string;
  role: "user" | "assistant";
  content: string;
  senderUserId: string | null;
  senderAgentId: string | null;
  senderName: string | null;
  channel: string | null;
  createdAt: string;
}

export interface ThinkingState {
  agentId: string;
  agentName: string;
  delta: string;
  done: boolean;
}

/** 任务生命周期系统通知（P2-9 三环节事件回流；仅实时可见，不落消息表） */
export interface RoomTaskNotice {
  noticeId: string;
  kind: "task.created" | "task.updated";
  taskId: string;
  title: string;
  status: string;
  previousStatus?: string | null;
  byName?: string | null;
  at: string;
}

/** 渠道客服会话线程（R3b：房间 SSE 中非 room 会话的事件 = 外部 IM 渠道客服会话） */
export interface ChannelThread {
  conversationId: string;
  messages: RoomMessage[];
  takeover: { mode: string; reason: string | null } | null;
  thinking: ThinkingState | null;
}

interface RoomEventEnvelope {
  eventId: string;
  eventType: string;
  projectId: string;
  conversationId: string;
  workspaceId: string;
  payload: Record<string, unknown>;
  timestamp: string;
}

const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 15_000;
const FAILURE_FALLBACK_THRESHOLD = 4;
const POLL_INTERVAL_MS = 2_000;

export interface ProjectRoomStreamState {
  messages: RoomMessage[];
  thinking: ThinkingState | null;
  taskNotices: RoomTaskNotice[];
  /** 非 room 会话的渠道客服线程（外部 IM 客户对话；R3b） */
  channelThreads: ChannelThread[];
  connection: "connecting" | "connected" | "reconnecting" | "polling";
}

const MAX_CHANNEL_THREADS = 4;
const MAX_THREAD_MESSAGES = 40;

export function useProjectRoomStream(
  projectId: string | undefined,
  conversationId: string | null,
  initialMessages: RoomMessage[] = [],
) {
  const [state, setState] = useState<ProjectRoomStreamState>({
    messages: initialMessages,
    thinking: null,
    taskNotices: [],
    channelThreads: [],
    connection: "connecting",
  });

  // ── R3b：渠道客服会话事件路由（房间 SSE 携带非 room 会话事件 = 外部客户/客服回复）──
  const upsertChannelThread = useCallback(
    (conversationId: string, mutate: (t: ChannelThread) => ChannelThread) => {
      setState((prev) => {
        const existing = prev.channelThreads.find((t) => t.conversationId === conversationId);
        const next = mutate(
          existing ?? { conversationId, messages: [], takeover: null, thinking: null },
        );
        const merged = existing
          ? prev.channelThreads.map((t) => (t.conversationId === conversationId ? next : t))
          : [...prev.channelThreads, next];
        // 按最近消息时间保序，超出上限丢弃最旧线程
        const sorted = [...merged]
          .sort((a, b) => new Date(b.messages.at(-1)?.createdAt ?? 0).getTime() - new Date(a.messages.at(-1)?.createdAt ?? 0).getTime())
          .slice(0, MAX_CHANNEL_THREADS);
        return { ...prev, channelThreads: sorted };
      });
    },
    [],
  );

  const messagesRef = useRef(initialMessages);
  const sinceRef = useRef<string | null>(null);
  const failureCountRef = useRef(0);
  const esRef = useRef<EventSource | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const appendMessage = useCallback((msg: RoomMessage) => {
    if (messagesRef.current.some((m) => m.messageId === msg.messageId)) return;
    const next = [...messagesRef.current, msg].sort(
      (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
    );
    messagesRef.current = next;
    sinceRef.current = msg.createdAt;
    setState((prev) => ({ ...prev, messages: next }));
  }, []);

  /**
   * 本地乐观追加（2026-10-30 修复）：发送方消息经此入流 ——
   * 此前 handleSend 直接 `stream.messages.push(msg)` 原地变更 state 数组，
   * 不经 setState 不触发重渲染，依赖后续 SSE 事件才"顺带"渲染（流断即静默）。
   */
  const appendLocalMessage = useCallback((msg: RoomMessage) => {
    appendMessage(msg);
  }, [appendMessage]);

  // HTTP 轮询兜底（SSE 连续失败时启用；?since= 增量拉取）
  const startPolling = useCallback(() => {
    if (pollTimerRef.current || !projectId || !conversationId) return;
    setState((prev) => ({ ...prev, connection: "polling" }));
    const poll = async () => {
      try {
        const qs = new URLSearchParams({ conversationId });
        if (sinceRef.current) qs.set("since", sinceRef.current);
        const res = await fetchWithWorkspace(
          `/api/projects/${projectId}/chat/messages?${qs.toString()}`,
        );
        if (!res.ok) return;
        const json = await res.json();
        const incoming: RoomMessage[] = json?.data?.messages ?? [];
        for (const m of incoming) appendMessage(m);
      } catch {
        // 轮询单次失败忽略，下个周期重试
      }
    };
    void poll();
    pollTimerRef.current = setInterval(poll, POLL_INTERVAL_MS);
  }, [projectId, conversationId, appendMessage]);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!projectId || !conversationId) return;
    let disposed = false;

    const handleEvent = (envelope: RoomEventEnvelope) => {
      // R3b：非 room 会话的事件 = 渠道客服会话（外部客户消息 / Agent 回复 / 接管状态 / 思考流）
      if (envelope.conversationId !== conversationId) {
        if (envelope.eventType === "room.message.created") {
          upsertChannelThread(envelope.conversationId, (t) => {
            const msg = envelope.payload as unknown as RoomMessage;
            if (t.messages.some((m) => m.messageId === msg.messageId)) return t;
            const messages = [...t.messages, msg].slice(-MAX_THREAD_MESSAGES);
            return { ...t, messages, thinking: null };
          });
        } else if (envelope.eventType === "room.agent.thinking") {
          const p = envelope.payload as unknown as ThinkingState;
          upsertChannelThread(envelope.conversationId, (t) => ({
            ...t,
            thinking: p.done ? null : p,
          }));
        } else if (envelope.eventType === "room.takeover.changed") {
          const p = envelope.payload as unknown as { mode: string; byUserId: string | null; reason: string | null };
          upsertChannelThread(envelope.conversationId, (t) => ({
            ...t,
            takeover: { mode: p.mode, reason: p.reason },
          }));
        }
        return;
      }
      if (envelope.eventType === "room.message.created") {
        appendMessage(envelope.payload as unknown as RoomMessage);
      } else if (envelope.eventType === "room.agent.thinking") {
        const p = envelope.payload as unknown as ThinkingState;
        setState((prev) => ({ ...prev, thinking: p.done ? null : p }));
      } else if (envelope.eventType === "room.task.created" || envelope.eventType === "room.task.updated") {
        // P2-9：任务生命周期系统通知（同一任务的连续更新只保留最新一条）
        const p = envelope.payload as unknown as {
          taskId: string; title: string; status: string; previousStatus?: string | null; byName?: string | null;
        };
        const kind = envelope.eventType === "room.task.created" ? "task.created" : "task.updated";
        setState((prev) => {
          const notices = prev.taskNotices.filter((n) => n.taskId !== p.taskId);
          notices.push({
            noticeId: envelope.eventId,
            kind,
            taskId: p.taskId,
            title: p.title,
            status: p.status,
            previousStatus: p.previousStatus ?? null,
            byName: p.byName ?? null,
            at: envelope.timestamp,
          });
          return { ...prev, taskNotices: notices.slice(-10) };
        });
      }
      // room.takeover.changed：M4 批次接入后在此扩展
    };

    const connect = (attempt: number) => {
      if (disposed) return;
      setState((prev) => ({
        ...prev,
        connection: attempt === 0 ? "connecting" : "reconnecting",
      }));

      const url = `/api/projects/${projectId}/chat/stream?projectId=${encodeURIComponent(projectId)}&conversationId=${encodeURIComponent(conversationId)}`;
      const es = new EventSource(url);
      esRef.current = es;

      es.onopen = () => {
        if (disposed) return;
        failureCountRef.current = 0;
        stopPolling();
        setState((prev) => ({ ...prev, connection: "connected" }));
      };

      const onNamed = (msg: MessageEvent) => {
        try {
          handleEvent(JSON.parse(msg.data) as RoomEventEnvelope);
        } catch {
          // 解析失败忽略（fail-safe）
        }
      };
      es.addEventListener("room.message.created", onNamed as EventListener);
      es.addEventListener("room.agent.thinking", onNamed as EventListener);
      es.addEventListener("room.takeover.changed", onNamed as EventListener);
      es.addEventListener("room.task.created", onNamed as EventListener);
      es.addEventListener("room.task.updated", onNamed as EventListener);

      // room.snapshot 首帧：仅当本地尚无消息时采纳（避免覆盖已渲染流）
      es.addEventListener("room.snapshot", ((msg: MessageEvent) => {
        try {
          const data = JSON.parse(msg.data) as { conversationId: string; messages: RoomMessage[] };
          if (messagesRef.current.length === 0) {
            messagesRef.current = data.messages;
            sinceRef.current = data.messages.at(-1)?.createdAt ?? null;
            setState((prev) => ({ ...prev, messages: data.messages }));
          }
        } catch {
          // ignore
        }
      }) as EventListener);

      es.onerror = () => {
        if (disposed) return;
        es.close();
        esRef.current = null;
        failureCountRef.current += 1;
        if (failureCountRef.current >= FAILURE_FALLBACK_THRESHOLD) {
          // 连续失败 → 降级轮询（SSE 由轮询状态可见性兜底，不再重试建连）
          startPolling();
          return;
        }
        const delay = Math.min(RECONNECT_BASE_MS * 2 ** failureCountRef.current, RECONNECT_MAX_MS);
        reconnectTimerRef.current = setTimeout(() => connect(failureCountRef.current), delay);
      };
    };

    connect(0);

    return () => {
      disposed = true;
      esRef.current?.close();
      esRef.current = null;
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      stopPolling();
    };
  }, [projectId, conversationId, appendMessage, upsertChannelThread, startPolling, stopPolling]);

  return { ...state, appendLocalMessage };
}
