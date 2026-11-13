"use client";

import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";

/**
 * 聊天工作区话题状态 —— /workspace/chat
 *
 * 2026-11-13 交互简化（ADMIN 反馈）：多话题横向标签退役，回归单视图语义——
 * - 页面始终只有一个对话视图；点击【新对话】（侧栏 / ⌘N / 命令面板）任何情况下
 *   都把工作区重置为一个全新空白话题（startNewTopic）；
 * - 历史对话无需前端标签承载：每条对话均已落库，可随时从左侧【最近】重新打开；
 * - 服务端后台运行持久化机制不变：重置时正在生成的对话由服务端继续完成并落库。
 *
 * 作用域说明：话题元数据为前端内存态；流式内容由服务端后台运行持久化：
 * 切路由/重置导致话题组件卸载后，服务端继续生成直到完成并写入会话库。
 */

export interface ChatTopic {
  id: string;
  /** 标题：默认「新话题」，首条用户消息发送后截取前 16 字（元数据，供调试/未来展示） */
  title: string;
  /** 该话题是否正在流式输出 */
  isStreaming: boolean;
  /** 后台话题完成产出后未被查看过 */
  hasUnread: boolean;
  /**
   * 最近一次对话的服务端后台运行 ID（响应头 X-Bg-Run-Id）。
   * 话题组件卸载后，重进话题页凭此 ID 轮询 /api/chat/background
   * 恢复进度；服务端完成后凭 conversationId 加载完整对话。
   */
  backgroundRunId: string | null;
  /**
   * 话题当前挂载的会话 ID（?load= 加载历史对话 / 后台运行落库后回填）。
   * 元数据字段：用于区分「空白话题」与「已触达话题」。
   */
  conversationId: string | null;
  createdAt: number;
}

interface ChatTopicsState {
  /** 始终恰好一个话题（2026-11-13 单视图语义；旧多话题数据在 rehydrate 时收拢） */
  topics: ChatTopic[];
  activeTopicId: string;
  /** 话题独立的输入框内容 */
  inputs: Record<string, string>;
  /**
   * 可见响应信号：startNewTopic 每次调用递增。CommandBox 以此为 focusKey，
   * 值变化（含新视图挂载）即聚焦输入框——保证每次点击【新对话】都有可见响应。
   * 瞬态 UI 信号，不持久化（partialize 排除）。
   */
  topicFocusSignal: number;

  /** 重置为全新空白话题：任何情况下调用都产生一个干净的新对话视图 */
  startNewTopic: () => string;
  setTopicInput: (id: string, input: string | ((prev: string) => string)) => void;
  clearTopicInput: (id: string) => void;
  /** 同步流式状态（供重进页面恢复后台进度时使用） */
  setTopicStreaming: (id: string, streaming: boolean) => void;
  /** 记录话题最近一次对话的服务端后台运行 ID（X-Bg-Run-Id） */
  setTopicBackgroundRunId: (id: string, runId: string) => void;
  /** 记录话题挂载的会话 ID（加载历史对话后回填） */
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

/**
 * rehydrate 归一化：旧版多话题 sessionStorage（topics.length > 1）收拢为激活话题，
 * 其余话题及其草稿一并丢弃（历史对话均在会话库中，可从【最近】重开）。
 * 纯函数单独导出，便于单测锁定。
 */
export function collapseToActiveTopic(
  topics: ChatTopic[],
  activeTopicId: string,
  inputs: Record<string, string>,
): { topics: ChatTopic[]; activeTopicId: string; inputs: Record<string, string> } {
  if (topics.length <= 1) return { topics, activeTopicId: activeTopicId || topics[0]?.id || "", inputs };
  const active =
    topics.find((t) => t.id === activeTopicId) ?? topics[topics.length - 1];
  const keptInputs: Record<string, string> = {};
  if (inputs[active.id]) keptInputs[active.id] = inputs[active.id];
  return { topics: [active], activeTopicId: active.id, inputs: keptInputs };
}

export const useChatTopicsStore = create<ChatTopicsState>()(
  persist(
    (set) => ({
  topics: [createDefaultTopic()],
  activeTopicId: "", // 延迟绑定：首帧由 ensureActiveTopicId 纠正
  inputs: {},
  topicFocusSignal: 0,

  startNewTopic: () => {
    // 2026-11-13 单视图重置语义（ADMIN 反馈「新对话点了没反应 / 横向标签多余」）：
    // 不做任何判空复用护栏——任何情况下调用都整体替换为全新空白话题，
    // 保证点击【新对话】永远得到一个干净的新对话框。
    // 正在进行的对话由服务端后台运行继续完成并落库，可从【最近】重新打开。
    const topic = createDefaultTopic();
    set((state) => ({
      topics: [topic],
      activeTopicId: topic.id,
      inputs: {},
      topicFocusSignal: state.topicFocusSignal + 1,
    }));
    return topic.id;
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
      topics: state.topics.map((t) => (t.id === id ? { ...t, isStreaming: streaming } : t)),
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
      // 话题元数据（含 backgroundRunId）持久化到 sessionStorage —— 浏览器刷新后
      // 话题仍可凭 runId 轮询 /api/chat/background 恢复后台进度。
      name: "orrix-chat-topics",
      storage: createJSONStorage(() => sessionStorage),
      partialize: (s) => ({
        topics: s.topics.map((t) => ({ ...t, isStreaming: false })),
        activeTopicId: s.activeTopicId,
        inputs: s.inputs,
        // topicFocusSignal 为瞬态 UI 信号，不持久化（刷新后归零，避免重挂载误聚焦）
      }),
      // 2026-11-13：旧版多话题数据收拢为激活话题（单视图语义迁移）
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<ChatTopicsState>;
        const merged = { ...current, ...p } as ChatTopicsState;
        const collapsed = collapseToActiveTopic(
          merged.topics.length > 0 ? merged.topics : current.topics,
          merged.activeTopicId,
          merged.inputs ?? {},
        );
        return { ...merged, ...collapsed };
      },
    },
  ),
);

/** 确保激活话题 ID 有效（store 复原 / 话题被重置后的兜底） */
export function ensureActiveTopicId(topics: ChatTopic[], activeTopicId: string): string {
  return topics.some((t) => t.id === activeTopicId) ? activeTopicId : (topics[topics.length - 1]?.id ?? "");
}
