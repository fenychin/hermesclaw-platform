"use client";

/**
 * useLiveBrowserSessionStore —— LiveBrowserSession 元数据跨组件共享 store
 *
 * Phase 4 闭环修复：让 add-menu-popover / live-browser-button / useSearchRun
 * 都通过同一个 store 共享 sessionId + viewerUrl（避免 hook 调用链断裂）。
 *
 * 设计要点（CLAUDE.md §2.2）：
 * - 不耦合 zustand-ui-store（避免污染通用 store）
 * - 仅暴露 setLiveViewerUrl / clearLiveViewerSession + 读取 selector
 * - 调用方按需选择：event handler 用 useStore.getState()，
 *   React 组件用 useLiveBrowserSessionStore(selector) 订阅
 */

import { create } from "zustand"

export interface LiveBrowserSessionState {
  sessionId: string | null
  viewerUrl: string | null
  profileId: string | null
  cookiesInjected: boolean
  /** 最近一次设置的来源（live-browser-button / add-menu-popover / api bridge） */
  source: "live_browser_button" | "add_menu_popover" | "agent_bridge" | null

  // ─── Phase 5.8：LLM 工具调用状态反馈 + 人工介入 ───

  /**
   * LLM 是否正在控制浏览器（呼吸边框触发条件）。
   *
   * 由 useChat 监听 SSE browser_tool_start / browser_tool_end 帧设置：
   *   - browser_tool_start → true（呼吸边框开启）
   *   - browser_tool_end   → false（呼吸边框关闭）
   */
  aiControlling: boolean

  /**
   * 最近一次工具调用信息（用于顶部"AI 正在操作 navigate..."提示条）。
   */
  lastToolCall: {
    name: "navigate" | "screenshot" | "extract_text" | "click" | string
    args: Record<string, unknown>
    ts: number
  } | null

  /**
   * 控制权模式：
   *   - "ai"    —— LLM 工具调用闭环激活（liveBrowserSessionId 透传给 /api/chat）
   *   - "human" —— 人工介入模式，暂停 LLM 工具调用，用户通过 URL 栏手动导航
   *
   * 切换为 "human" 时前端不再传 liveBrowserSessionId，LLM 无法触发工具调用。
   * 切换回 "ai" 时恢复透传。
   */
  controlMode: "ai" | "human"

  /**
   * 浏览器导航历史栈（供顶部导航栏后退/前进按钮使用）。
   * navigate 工具或 URL 栏输入新 URL 时 push 到 history 栈。
   */
  urlHistory: string[]
  /** 当前在 urlHistory 中的游标位置（-1 表示空栈） */
  urlHistoryCursor: number
}

interface LiveBrowserSessionActions {
  setLiveViewerUrl: (
    sessionId: string | null,
    viewerUrl: string | null,
    extras?: { profileId?: string; cookiesInjected?: boolean; source?: LiveBrowserSessionState["source"] },
  ) => void
  clearLiveBrowserSession: () => void

  // ─── Phase 5.8：工具调用状态 + 人工介入 + URL 历史 ───

  /** SSE browser_tool_start 帧触发：设置 aiControlling=true + 记录 lastToolCall */
  setAiToolStart: (tool: { name: string; args: Record<string, unknown> }) => void
  /** SSE browser_tool_end 帧触发：设置 aiControlling=false */
  setAiToolEnd: () => void
  /** 切换控制权模式（ai ↔ human） */
  setControlMode: (mode: "ai" | "human") => void
  /** 推入新 URL 到历史栈（截断游标之后的记录） */
  pushUrlHistory: (url: string) => void
  /** 后退：游标 -1，返回目标 URL（null 表示已在栈首） */
  goBackUrl: () => string | null
  /** 前进：游标 +1，返回目标 URL（null 表示已在栈尾） */
  goForwardUrl: () => string | null
}

const INITIAL: LiveBrowserSessionState = {
  sessionId: null,
  viewerUrl: null,
  profileId: null,
  cookiesInjected: false,
  source: null,
  aiControlling: false,
  lastToolCall: null,
  controlMode: "ai",
  urlHistory: [],
  urlHistoryCursor: -1,
}

export const useLiveBrowserSessionStore = create<
  LiveBrowserSessionState & LiveBrowserSessionActions
>((set, get) => ({
  ...INITIAL,
  setLiveViewerUrl: (sessionId, viewerUrl, extras) =>
    set({
      sessionId,
      viewerUrl,
      profileId: extras?.profileId ?? null,
      cookiesInjected: Boolean(extras?.cookiesInjected),
      source: extras?.source ?? null,
    }),
  clearLiveBrowserSession: () => set({ ...INITIAL }),

  // ─── Phase 5.8 实现 ───
  setAiToolStart: (tool) =>
    set({
      aiControlling: true,
      lastToolCall: { name: tool.name, args: tool.args, ts: Date.now() },
    }),
  setAiToolEnd: () => set({ aiControlling: false }),
  setControlMode: (mode) => set({ controlMode: mode }),
  pushUrlHistory: (url) => {
    const { urlHistory, urlHistoryCursor } = get()
    // 截断游标之后的记录（标准浏览器历史行为）
    const truncated = urlHistory.slice(0, urlHistoryCursor + 1)
    // 避免连续重复
    if (truncated[truncated.length - 1] === url) {
      set({ urlHistory: truncated, urlHistoryCursor: truncated.length - 1 })
      return
    }
    const next = [...truncated, url]
    // 上限 50 条防止无限增长
    const capped = next.length > 50 ? next.slice(next.length - 50) : next
    set({ urlHistory: capped, urlHistoryCursor: capped.length - 1 })
  },
  goBackUrl: () => {
    const { urlHistory, urlHistoryCursor } = get()
    if (urlHistoryCursor <= 0) return null
    const newCursor = urlHistoryCursor - 1
    set({ urlHistoryCursor: newCursor })
    return urlHistory[newCursor] ?? null
  },
  goForwardUrl: () => {
    const { urlHistory, urlHistoryCursor } = get()
    if (urlHistoryCursor >= urlHistory.length - 1) return null
    const newCursor = urlHistoryCursor + 1
    set({ urlHistoryCursor: newCursor })
    return urlHistory[newCursor] ?? null
  },
}))