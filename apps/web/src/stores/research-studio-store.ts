"use client"

/**
 * Research Studio Zustand Store
 *
 * 4 阶段交互状态机（CLAUDE.md §11.7 反模式 1+2+3：避免 SSE 重连、避免时序引用、避免 selector 抖动）
 *
 * 状态：
 * - isOpen / stage / session 三大核心字段
 * - session 包含 topic + clarification + plan + stream + preview
 * - 所有 SSE 事件更新走单一路径（appendSource / setSynthesis 等 action）
 *
 * 设计原则：
 * - 单一 Zustand store（与 useLiveBrowserViewerStore / useSessionStore 平级）
 * - 不依赖服务端历史（用户决策：不持久化）
 * - 重置用 reset() 一次性清空
 * - 引用稳定性：所有 action 用普通方法（zustand 自动引用稳定）
 */

import { create } from "zustand"
import type {
  ClarifyQuestion,
  ClarifyAnswer,
  PlanResponse,
  ResearchStreamEvent,
  SourceFoundEvent,
} from "@orrix/agent-os/event-contracts"

// ─── 类型定义 ────────────────────────────────────────────────────────

export type StudioStage = "idle" | "clarify" | "plan" | "stream" | "preview"

export interface ResearchStudioSession {
  /** 会话 ID（crypto.randomUUID() 生成） */
  sessionId: string
  /** 用户原始 topic */
  topic: string
  /** 语言 */
  language?: string
  /** 行业 ID */
  industryId?: string

  /** Stage 1：Clarify */
  clarification?: {
    questions: ClarifyQuestion[]
    summary: string
    answers: ClarifyAnswer[]
  }

  /** Stage 2：Plan */
  plan?: PlanResponse

  /** Stage 3：Stream（实时进度） */
  stream?: {
    subQueries: string[]
    /** 已发现的来源（按时间顺序） */
    foundSources: SourceFoundEvent[]
    /** 已完成的子问题文本集合 */
    completedSubQueries: string[]
    /** 最终合成报告 */
    synthesis?: string
    /** 错误信息 */
    error?: { code: string; message: string }
    /** 总耗时 ms */
    totalDurationMs?: number
    /** 来自 Python service 的 mode */
    mode?: string
  }

  /** Stage 4：Preview */
  preview?: {
    markdownSynthesis: string
    htmlReport?: string
    kpiMetrics?: Array<{
      label: string
      value: string
      delta?: string
      sentiment: "positive" | "negative" | "neutral"
    }>
    htmlLoading?: boolean
    htmlError?: string
  }

  /**
   * v3.45 DeepResearchCard 折叠/展开状态。
   * 用下划线前缀避免与契约字段混淆；DeepResearchCard 专用，不写入 API。
   */
  _expanded?: boolean
}

interface ResearchStudioState {
  /** 是否打开右栏面板 */
  isOpen: boolean
  /** 当前阶段 */
  stage: StudioStage
  /** 当前会话 */
  session: ResearchStudioSession | null
  /**
   * v3.45 DeepResearchCard 折叠/展开状态。
   * 独立顶层字段（不放在 session 里），避免污染契约。
   */
  expanded: boolean

  // ─── Actions ──────────────────────────────────────────────────────

  /** 打开 Studio 并初始化新会话 */
  openWith: (input: { topic: string; language?: string; industryId?: string }) => void
  /** 关闭 Studio 并清空 session（深度研究模式 + 动态浏览器同时只能开一个） */
  close: () => void
  /** 跳转阶段 */
  setStage: (stage: StudioStage) => void
  /** 写入 Clarify 阶段产物 */
  setClarification: (input: {
    questions: ClarifyQuestion[]
    summary: string
    readyToPlan: boolean
  }) => void
  /** 写入用户的 Clarify 答案 */
  setClarifyAnswers: (answers: ClarifyAnswer[]) => void
  /** 写入 Plan 阶段产物 */
  setPlan: (plan: PlanResponse) => void
  /** Stream 阶段：累加已发现来源（避免 setState 全量替换触发渲染抖动） */
  appendFoundSource: (event: SourceFoundEvent) => void
  /** Stream 阶段：标记子问题完成 */
  markSubQueryDone: (subQuery: string, durationMs: number) => void
  /** Stream 阶段：plan_ready 时写入子问题列表 */
  setSubQueries: (subQueries: string[]) => void
  /** Stream 阶段：aggregator_done 时写入最终 synthesis */
  setSynthesis: (input: {
    synthesis: string
    sourceUrls: string[]
    totalDurationMs: number
    mode: string
    degraded: boolean
  }) => void
  /** Stream 阶段：错误中断 */
  setStreamError: (error: { code: string; message: string }) => void
  /** Preview 阶段：写入 HTML 报告 */
  setHtmlReport: (input: { html: string; kpiMetrics: ResearchStudioSession["preview"] extends infer P ? P extends { kpiMetrics?: infer K } ? K : never : never }) => void
  /** Preview 阶段：HTML 生成中状态 */
  setHtmlLoading: (loading: boolean) => void
  /** Preview 阶段：HTML 生成失败 */
  setHtmlError: (error: string) => void
  /** 一键重置（关闭 + 清空） */
  reset: () => void
  /** v3.45 DeepResearchCard：设置浮层展开/折叠 */
  setExpanded: (expanded: boolean) => void
}

// ─── Store 实现 ──────────────────────────────────────────────────────

export const useResearchStudioStore = create<ResearchStudioState>((set) => ({
  isOpen: false,
  stage: "idle",
  session: null,
  expanded: false,

  openWith: (input) =>
    set(() => ({
      isOpen: true,
      stage: "clarify",
      expanded: true, // 默认展开（用户主动触发研究 → 立即看到进度）
      session: {
        sessionId:
          typeof crypto !== "undefined" && "randomUUID" in crypto
            ? crypto.randomUUID()
            : `studio_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
        topic: input.topic,
        language: input.language,
        industryId: input.industryId,
      },
    })),

  close: () =>
    set(() => ({
      isOpen: false,
      stage: "idle",
      expanded: false,
    })),

  reset: () =>
    set(() => ({
      isOpen: false,
      stage: "idle",
      session: null,
      expanded: false,
    })),

  setExpanded: (expanded) => set(() => ({ expanded })),

  setStage: (stage) =>
    set((s) =>
      s.session === null
        ? s
        : {
            stage,
          },
    ),

  setClarification: ({ questions, summary }) =>
    set((s) => {
      if (!s.session) return s
      return {
        session: {
          ...s.session,
          clarification: {
            questions,
            summary,
            answers: s.session.clarification?.answers ?? [],
          },
        },
      }
    }),

  setClarifyAnswers: (answers) =>
    set((s) => {
      if (!s.session) return s
      return {
        session: {
          ...s.session,
          clarification: s.session.clarification
            ? { ...s.session.clarification, answers }
            : undefined,
        },
      }
    }),

  setPlan: (plan) =>
    set((s) => {
      if (!s.session) return s
      return { session: { ...s.session, plan } }
    }),

  setSubQueries: (subQueries) =>
    set((s) => {
      if (!s.session) return s
      return {
        session: {
          ...s.session,
          stream: {
            subQueries,
            foundSources: s.session.stream?.foundSources ?? [],
            completedSubQueries: s.session.stream?.completedSubQueries ?? [],
          },
        },
      }
    }),

  appendFoundSource: (event) =>
    set((s) => {
      if (!s.session) return s
      const existing = s.session.stream?.foundSources ?? []
      // 防御性去重：同一 URL 不重复添加（虽然 SSE 通常不会重复）
      if (existing.some((x) => x.url === event.url)) return s
      return {
        session: {
          ...s.session,
          stream: {
            subQueries: s.session.stream?.subQueries ?? [],
            foundSources: [...existing, event],
            completedSubQueries: s.session.stream?.completedSubQueries ?? [],
          },
        },
      }
    }),

  markSubQueryDone: (subQuery, durationMs) =>
    set((s) => {
      if (!s.session) return s
      const completed = s.session.stream?.completedSubQueries ?? []
      if (completed.includes(subQuery)) return s
      void durationMs // 当前 UI 不展示每子问题耗时，留位供未来扩展
      return {
        session: {
          ...s.session,
          stream: {
            ...s.session.stream,
            subQueries: s.session.stream?.subQueries ?? [],
            foundSources: s.session.stream?.foundSources ?? [],
            completedSubQueries: [...completed, subQuery],
          },
        },
      }
    }),

  setSynthesis: ({ synthesis, sourceUrls, totalDurationMs, mode, degraded }) =>
    set((s) => {
      if (!s.session) return s
      void sourceUrls // sourceUrls 已通过 source_found 事件分散收集；aggregator_done 再次给出时仅用于审计
      void degraded // 同上
      return {
        session: {
          ...s.session,
          stream: {
            ...s.session.stream,
            subQueries: s.session.stream?.subQueries ?? [],
            foundSources: s.session.stream?.foundSources ?? [],
            completedSubQueries: s.session.stream?.completedSubQueries ?? [],
            synthesis,
            totalDurationMs,
            mode,
          },
          // 同步写入 preview.markdownSynthesis，便于 Stage 4 直接消费
          preview: {
            ...(s.session.preview ?? { markdownSynthesis: "" }),
            markdownSynthesis: synthesis,
          },
        },
        stage: "preview",
      }
    }),

  setStreamError: (error) =>
    set((s) => {
      if (!s.session) return s
      return {
        session: {
          ...s.session,
          stream: {
            ...s.session.stream,
            subQueries: s.session.stream?.subQueries ?? [],
            foundSources: s.session.stream?.foundSources ?? [],
            completedSubQueries: s.session.stream?.completedSubQueries ?? [],
            error,
          },
        },
      }
    }),

  setHtmlReport: ({ html, kpiMetrics }) =>
    set((s) => {
      if (!s.session) return s
      return {
        session: {
          ...s.session,
          preview: {
            ...(s.session.preview ?? { markdownSynthesis: s.session.stream?.synthesis ?? "" }),
            htmlReport: html,
            kpiMetrics: kpiMetrics as ResearchStudioSession["preview"] extends infer P
              ? P extends { kpiMetrics?: infer K }
                ? K
                : never
              : never,
            htmlLoading: false,
            htmlError: undefined,
          },
        },
      }
    }),

  setHtmlLoading: (loading) =>
    set((s) => {
      if (!s.session) return s
      return {
        session: {
          ...s.session,
          preview: {
            ...(s.session.preview ?? { markdownSynthesis: s.session.stream?.synthesis ?? "" }),
            htmlLoading: loading,
            htmlError: loading ? undefined : s.session.preview?.htmlError,
          },
        },
      }
    }),

  setHtmlError: (error) =>
    set((s) => {
      if (!s.session) return s
      return {
        session: {
          ...s.session,
          preview: {
            ...(s.session.preview ?? { markdownSynthesis: s.session.stream?.synthesis ?? "" }),
            htmlLoading: false,
            htmlError: error,
          },
        },
      }
    }),
}))

// ─── 类型辅助：快速取出 store 中的关键字段 ─────────────────────────

/** 顶层非 selector 读取（避免 useEffect 中订阅整个 store 触发重渲染） */
export const getResearchStudioStore = () => useResearchStudioStore.getState()

/** 处理 SSE 事件 payload 的统一分发入口（被 StreamStage useEffect 调用） */
export function dispatchStreamEvent(event: ResearchStreamEvent): void {
  const store = getResearchStudioStore()
  switch (event.event) {
    case "plan_ready":
      store.setSubQueries(event.subQueries)
      break
    case "source_found":
      store.appendFoundSource(event)
      break
    case "sub_query_done":
      store.markSubQueryDone(event.subQuery, event.durationMs)
      break
    case "aggregator_done":
      store.setSynthesis({
        synthesis: event.synthesis,
        sourceUrls: event.sourceUrls,
        totalDurationMs: event.totalDurationMs,
        mode: event.mode,
        degraded: event.degraded,
      })
      break
    case "error":
      store.setStreamError({ code: event.code, message: event.message })
      break
    case "done":
      // aggregator_done 已自动切到 preview，done 仅作收尾标记（当前无 UI 消费）
      break
  }
}
