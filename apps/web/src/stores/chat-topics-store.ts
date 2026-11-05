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
  /**
   * 2026-11-05【+】失效修复（ADMIN 升级反馈「点击没有响应」）：话题当前挂载的会话 ID
   * （?load= 加载历史对话 / 后台运行落库后回填）。非 null 即视为「已触达」——
   * addTopic 防重护栏不得复用该话题（此前 loadConversation 不改名标题，满屏对话的
   * 话题被误判为空话题，点【+】复用已激活话题导致零响应）。
   * 旧 sessionStorage 数据无此字段，运行时按 null（未挂载）处理。
   */
  conversationId: string | null;
  createdAt: number;
}

interface ChatTopicsState {
  topics: ChatTopic[];
  activeTopicId: string;
  /** 每个话题独立的输入框内容（替代共享的 ui-store.newTopicInput） */
  inputs: Record<string, string>;
  /**
   * 2026-11-05【+】可见响应信号：addTopic 命中防重复用（或新建）时递增。
   * CommandBox 以此为 focusKey，值变化即聚焦输入框——保证每次点击【+】
   * 即使复用已有空话题也有可见响应（光标落进输入框）。
   * 瞬态 UI 信号，不持久化（partialize 排除）。
   */
  topicFocusSignal: number;

  addTopic: () => string;
  removeTopic: (id: string) => void;
  setActiveTopic: (id: string) => void;
  setTopicInput: (id: string, input: string | ((prev: string) => string)) => void;
  clearTopicInput: (id: string) => void;
  /** 同步流式状态：后台话题从「生成中」变为「完成」时打未读标记 */
  setTopicStreaming: (id: string, streaming: boolean) => void;
  /** 记录话题最近一次对话的服务端后台运行 ID（X-Bg-Run-Id） */
  setTopicBackgroundRunId: (id: string, runId: string) => void;
  /** 2026-11-05：记录话题挂载的会话 ID（加载历史对话后回填，防重护栏据此判「已触达」） */
  setTopicConversationId: (id: string, conversationId: string) => void;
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
  conversationId: null,
  createdAt: Date.now(),
});

export const useChatTopicsStore = create<ChatTopicsState>()(
  persist(
    (set, get) => ({
  topics: [createDefaultTopic()],
  activeTopicId: "", // 延迟绑定：首帧由 ensureActiveTopic 纠正
  inputs: {},
  topicFocusSignal: 0,

  addTopic: () => {
    // 2026-11-05 防重护栏（ADMIN 反馈一次点击双开）：语义化判空复用——
    // 尾部话题仍是「未触达的空话题」（未流式、无后台任务、无输入、标题未改名）
    // 时直接复用并激活，不新增标签。相比早前的 400ms 时间窗，语义化判空
    // 不依赖事件触发间隔，任何路径（侧栏「+」/页内「+」/双触发/慢速双击）
    // 都不会产生连续两个空「新话题」标签，每点击一次至多多一个新标签。
    //
    // 2026-11-05【+】失效修复（ADMIN 升级反馈「点击没有响应」）：
    // (1) 护栏条件补上 conversationId 判空——?load= 加载历史对话的话题因
    //     loadConversation 不改名标题，被旧护栏误判为「未触达空话题」，
    //     点【+】复用已激活话题导致零响应；已挂载会话一律正常新增话题。
    // (2) 复用/新建路径统一递增 topicFocusSignal，CommandBox 以其为 focusKey
    //     聚焦输入框——即便命中复用（含已激活的空白话题），每次点击都有
    //     可见响应（光标落进输入框），不再「点了没反应」。
    const state = get();
    const last = state.topics[state.topics.length - 1];
    if (
      last &&
      !last.isStreaming &&
      last.backgroundRunId === null &&
      last.conversationId == null &&
      (last.title === "新话题" || !last.title.trim()) &&
      (state.inputs[last.id] ?? "").trim() === ""
    ) {
      if (state.activeTopicId !== last.id) {
        set({ activeTopicId: last.id, topicFocusSignal: state.topicFocusSignal + 1 });
      } else {
        set({ topicFocusSignal: state.topicFocusSignal + 1 });
      }
      return last.id;
    }
    const topic = createDefaultTopic();
    set((state) => ({
      topics: [...state.topics, topic],
      activeTopicId: topic.id,
      topicFocusSignal: state.topicFocusSignal + 1,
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

  setTopicConversationId: (id, conversationId) =>
    set((state) => ({
      topics: state.topics.map((t) => (t.id === id ? { ...t, conversationId } : t)),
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
        // topicFocusSignal 为瞬态 UI 信号，不持久化（刷新后归零，避免重挂载误聚焦）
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
