"use client";

/**
 * Live Browser Panel —— 右栏面板 Zustand Store + Hook
 *
 * 三域边界（CLAUDE.md §2.2）：纯 UI state，不耦合具体业务逻辑。
 * - 由 live-browser-button.tsx / Phase 3 add-menu-popover "动态浏览器" 触发
 * - 暴露给 LiveBrowserPanel 组件订阅
 *
 * 设计要点：
 * - viewerUrl 来自后端 /api/browser/profiles/[id]/session 返回的 liveViewerUrl
 * - profileId 用于 stop API 反查
 * - sessionId 用于 stop API
 * - cookiesInjected 用于面板徽标提示用户"已用你的账户登录"
 */

import { create } from "zustand";

export interface LiveBrowserViewerState {
  isOpen: boolean;
  /** 后端 /api/browser/profiles/[id]/session 返回的 liveViewerUrl（用于 <img src> 轮询） */
  viewerUrl: string | null;
  sessionId: string | null;
  profileId: string | null;
  /** 是否注入了 BrowserProfile.encryptedCookies（用于面板徽标提示用户） */
  cookiesInjected: boolean;
  /** 加载状态（用于按钮 spinner / 错误展示） */
  isLoading: boolean;
  errorMessage: string | null;
  /** AI 是否正在控制浏览器（canvas 模式 vs 人工介入模式） */
  aiControlling: boolean;
  /**
   * 【页面级隔离】浏览器会话的页面归属：
   *   - "chat"    —— 主对话框（/workspace/chat）
   *   - "project" —— 项目空间（/projects/[id]）
   *   - null      —— 未打开
   *
   * 根因：本 store 是模块级全局单例，无页面作用域。若不加归属标记，
   *   主对话框打开的动态浏览器会在项目空间同样被订阅渲染（跨页面同时显示，
   *   浪费资源且造成数据隔离疑虑）。每个页面只渲染 owner 与自身一致的浏览器面板。
   */
  owner: "chat" | "project" | null;
}

export interface LiveBrowserViewerActions {
  openViewer: (payload: {
    viewerUrl: string;
    sessionId: string;
    profileId: string;
    cookiesInjected?: boolean;
    owner: "chat" | "project";
  }) => void;
  setLoading: (loading: boolean) => void;
  setError: (message: string | null) => void;
  closeViewer: () => void;
}

export type LiveBrowserViewerStore = LiveBrowserViewerState & LiveBrowserViewerActions;

const INITIAL_STATE: LiveBrowserViewerState = {
  isOpen: false,
  viewerUrl: null,
  sessionId: null,
  profileId: null,
  cookiesInjected: false,
  isLoading: false,
  errorMessage: null,
  aiControlling: false,
  owner: null,
};

export const useLiveBrowserViewerStore = create<LiveBrowserViewerStore>((set) => ({
  ...INITIAL_STATE,

  openViewer: (payload) =>
    set({
      isOpen: true,
      viewerUrl: payload.viewerUrl,
      sessionId: payload.sessionId,
      profileId: payload.profileId,
      cookiesInjected: Boolean(payload.cookiesInjected),
      isLoading: false,
      errorMessage: null,
      owner: payload.owner,
    }),

  setLoading: (loading) => set({ isLoading: loading }),

  setError: (message) =>
    set({
      errorMessage: message,
      isLoading: false,
      // 错误时关闭面板，避免悬挂空 viewer
      isOpen: message ? false : true,
    }),

  closeViewer: () => set({ ...INITIAL_STATE }),
}));

/**
 * 便捷 hook：暴露稳定的 action 引用 + 状态订阅
 *
 * 用法：
 *   const { isOpen, openViewer, closeViewer } = useLiveBrowserPanel();
 *   const { viewerUrl, sessionId, profileId, cookiesInjected } = useLiveBrowserPanel();
 */
export function useLiveBrowserPanel() {
  const isOpen = useLiveBrowserViewerStore((s) => s.isOpen)
  const viewerUrl = useLiveBrowserViewerStore((s) => s.viewerUrl)
  const sessionId = useLiveBrowserViewerStore((s) => s.sessionId)
  const profileId = useLiveBrowserViewerStore((s) => s.profileId)
  const cookiesInjected = useLiveBrowserViewerStore((s) => s.cookiesInjected)
  const isLoading = useLiveBrowserViewerStore((s) => s.isLoading)
  const errorMessage = useLiveBrowserViewerStore((s) => s.errorMessage)
  const aiControlling = useLiveBrowserViewerStore((s) => s.aiControlling)
  const owner = useLiveBrowserViewerStore((s) => s.owner)

  const openViewer = useLiveBrowserViewerStore((s) => s.openViewer)
  const setLoading = useLiveBrowserViewerStore((s) => s.setLoading)
  const setError = useLiveBrowserViewerStore((s) => s.setError)
  const closeViewer = useLiveBrowserViewerStore((s) => s.closeViewer)

  return {
    isOpen,
    viewerUrl,
    sessionId,
    profileId,
    cookiesInjected,
    isLoading,
    errorMessage,
    aiControlling,
    owner,
    openViewer,
    setLoading,
    setError,
    closeViewer,
  }
}