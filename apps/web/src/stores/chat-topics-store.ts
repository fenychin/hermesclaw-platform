"use client";

import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";

/**
 * 多话题（Multi-Topic）聊天工作区状态 —— /workspace/chat
 *
 * 设计目标（2026-11-03）：
 * - 用户可随时通过【+】增加新话题框，不影响其他正在沟通的对话；
 * - 其他话题保持挂载（组件不卸载），对话流式继续直到完成为止；
 * - 可随时点击标签切换话题查看进度（后台话题完成时打未读标记）。
 *
 * 作用域说明：话题元数据为前端内存态；流式内容由服务端后台运行持久化
 * （2026-11-03 服务端任务持久化）：切路由后服务端继续生成直到完成，
 * 话题组件重新挂载时凭 backgroundRunId 轮询恢复进度。
 */

export interface ChatTopic {
  id: string;
  /** 标签标题：默认「新话题」，首条用户消息发送后截取前 16 字 */
  title: string;
  /** 该话题是否正在流式输出 */
  isStreaming: boolean;
  /** 后台话题完成产出后未被查看过（标签上显示提示点） */
  hasUnread: boolean;
  /**
   * 最近一次对话的服务端后台运行 ID（响应头 X-Bg-Run-Id，2026-11-03）。
   * 切路由导致话题组件卸载后，重进话题页凭此 ID 轮询 /api/chat/background
   * 恢复进度；服务端完成后凭 conversationId 加载完整对话。
   */
  backgroundRunId: string | null;
  createdAt: number;
}

interface ChatTopicsState {
  topics: ChatTopic[];
  activeTopicId: string;
  /** 每个话题独立的输入框内容（替代共享的 ui-store.newTopicInput） */
  inputs: Record<string, string>;

  addTopic: () => string;
  removeTopic: (id: string) => void;
  setActiveTopic: (id: string) => void;
  setTopicInput: (id: string, input: string | ((prev: string) => string)) => void;
  clearTopicInput: (id: string) => void;
  /** 同步流式状态：后台话题从「生成中」变为「完成」时打未读标记 */
  setTopicStreaming: (id: string, streaming: boolean) => void;
  /** 记录话题最近一次对话的服务端后台运行 ID（X-Bg-Run-Id） */
  setTopicBackgroundRunId: (id: string, runId: string) => void;
  /** 仅当话题仍是默认标题时用首条消息命名 */
  setTopicTitleIfDefault: (id: string, title: string) => void;
}

const genTopicId = (): string => `topic-${crypto.randomUUID()}`;

const createDefaultTopic = (): ChatTopic => ({
  id: genTopicId(),
  title: "新话题",
  isStreaming: false,
  hasUnread: false,
  backgroundRunId: null,
  createdAt: Date.now(),
});

export const useChatTopicsStore = create<ChatTopicsState>()(
  persist(
    (set, get) => ({
  topics: [createDefaultTopic()],
  activeTopicId: "", // 延迟绑定：首帧由 ensureActiveTopic 纠正
  inputs: {},

  addTopic: () => {
    // 2026-11-05 防重护栏（ADMIN 反馈一次点击双开）：语义化判空复用——
    // 尾部话题仍是「未触达的空话题」（未流式、无后台任务、无输入、标题未改名）
    // 时直接复用并激活，不新增标签。相比早前的 400ms 时间窗，语义化判空
    // 不依赖事件触发间隔，任何路径（侧栏「+」/页内「+」/双触发/慢速双击）
    // 都不会产生连续两个空「新话题」标签，每点击一次至多多一个新标签。
    const state = get();
    const last = state.topics[state.topics.length - 1];
    if (
      last &&
      !last.isStreaming &&
      last.backgroundRunId === null &&
      (last.title === "新话题" || !last.title.trim()) &&
      (state.inputs[last.id] ?? "").trim() === ""
    ) {
      if (state.activeTopicId !== last.id) {
        set({ activeTopicId: last.id });
      }
      return last.id;
    }
    const topic = createDefaultTopic();
    set((state) => ({
      topics: [...state.topics, topic],
      activeTopicId: topic.id,
    }));
    return topic.id;
  },

  removeTopic: (id) => {
    set((state) => {
      const remaining = state.topics.filter((t) => t.id !== id);
      const { inputs } = state;
      delete inputs[id];
      // 关闭最后一个话题时自动补一个空白话题，保证页面始终有可用入口
      if (remaining.length === 0) {
        const fresh = createDefaultTopic();
        return { topics: [fresh], activeTopicId: fresh.id, inputs: { ...inputs } };
      }
      // 关闭的是激活话题 → 激活相邻的右侧话题（无则最后一个）
      const closedIdx = state.topics.findIndex((t) => t.id === id);
      const nextActive =
        id === state.activeTopicId
          ? (remaining[closedIdx] ?? remaining[remaining.length - 1]).id
          : state.activeTopicId;
      return { topics: remaining, activeTopicId: nextActive, inputs: { ...inputs } };
    });
  },

  setActiveTopic: (id) => {
    set((state) => ({
      activeTopicId: id,
      // 切换即视为已读
      topics: state.topics.map((t) => (t.id === id ? { ...t, hasUnread: false } : t)),
    }));
  },

  setTopicInput: (id, input) =>
    set((state) => {
      const prev = state.inputs[id] ?? "";
      const next = typeof input === "function" ? input(prev) : input;
      return { inputs: { ...state.inputs, [id]: next } };
    }),

  clearTopicInput: (id) =>
    set((state) => ({ inputs: { ...state.inputs, [id]: "" } })),

  setTopicStreaming: (id, streaming) =>
    set((state) => ({
      topics: state.topics.map((t) => {
        if (t.id !== id) return t;
        // 后台话题：生成中 → 完成 的跳变且用户不在该话题 → 标记未读，提示「可点击查看进度」
        const justFinished = t.isStreaming && !streaming && state.activeTopicId !== id;
        return {
          ...t,
          isStreaming: streaming,
          hasUnread: justFinished ? true : streaming ? false : t.hasUnread,
        };
      }),
    })),

  setTopicBackgroundRunId: (id, runId) =>
    set((state) => ({
      topics: state.topics.map((t) => (t.id === id ? { ...t, backgroundRunId: runId } : t)),
    })),

  setTopicTitleIfDefault: (id, title) =>
    set((state) => ({
      topics: state.topics.map((t) =>
        t.id === id && (t.title === "新话题" || !t.title.trim())
          ? { ...t, title: title.slice(0, 16) || t.title }
          : t,
      ),
    })),
    }),
    {
      // 2026-11-03 服务端任务持久化配套：话题元数据（含 backgroundRunId）持久化到
      // sessionStorage —— 浏览器刷新后话题仍可凭 runId 轮询 /api/chat/background
      // 恢复后台进度（会话内容本身在数据库，由服务端完成后落库）。
      name: "orrix-chat-topics",
      storage: createJSONStorage(() => sessionStorage),
      partialize: (s) => ({
        topics: s.topics.map((t) => ({ ...t, isStreaming: false })),
        activeTopicId: s.activeTopicId,
        inputs: s.inputs,
      }),
    },
  ),
);

/** 确保激活话题 ID 有效（store 复原 / 话题被关闭后的兜底） */
export function ensureActiveTopicId(topics: ChatTopic[], activeTopicId: string): string {
  return topics.some((t) => t.id === activeTopicId) ? activeTopicId : (topics[topics.length - 1]?.id ?? "");
}

/** 标签页状态样式辅助：生成中呼吸点 / 未读实心点 */
export function topicStatusDotClass(topic: ChatTopic): string {
  if (topic.isStreaming) return "bg-primary animate-pulse";
  if (topic.hasUnread) return "bg-emerald-500";
  return "bg-transparent";
}
