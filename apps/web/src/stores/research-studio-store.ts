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

function stripOuterCodeFence(text: string): string {
  if (!text) return text
  const lines = text.split("\n")
  const firstIdx = lines.findIndex((line) => line.trim().length > 0)
  if (firstIdx < 0) return text
  const decl = lines[firstIdx].trim().match(/^(`{3,}|~{3,})[ \t]*(?:markdown|md)?[ \t]*$/i)
  if (!decl) return text
  const fence = decl[1]
  const closeRe = new RegExp(`^\\s*${fence[0]}{${fence.length},}\\s*$`)
  let closeIdx = -1
  for (let i = firstIdx + 1; i < lines.length; i += 1) {
    if (closeRe.test(lines[i])) {
      closeIdx = i
      break
    }
  }
  if (closeIdx < 0) {
    lines.splice(firstIdx, 1)
    return stripOuterCodeFence(lines.join("\n"))
  }
  let lastIdx = -1
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (lines[i].trim().length > 0) {
      lastIdx = i
      break
    }
  }
  if (closeIdx !== lastIdx) {
    const trailing = lines
      .slice(closeIdx + 1, lastIdx)
      .some((line) => line.trim().length > 0)
    if (closeRe.test(lines[lastIdx]) && !trailing) {
      lines.splice(lastIdx, 1)
      return stripOuterCodeFence(lines.join("\n"))
    }
    return text
  }
  const inner = lines.slice(firstIdx + 1, closeIdx).join("\n").trim()
  return inner ? stripOuterCodeFence(inner) : inner
}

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
  /** 前端选中的模型 ID（用于深研请求透传，保证后端遵循前端选择） */
  model?: string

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
    /** aggregator_done 携带的来源 URL 列表（2026-08-30 溯源修复） */
    sources?: string[]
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

  /**
   * 2026-08-30 持久化修复：是否由「报告折叠卡片」恢复而来的会话。
   * 为 true 时 PreviewStage 会在挂载后自动切换到 HTML 并触发生成，实现"点击卡片→重开报告"。
   */
  _restored?: boolean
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
  openWith: (input: { topic: string; language?: string; industryId?: string; model?: string }) => void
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
  /**
   * 2026-08-30 持久化修复：从对话里的「报告折叠卡片」恢复一个报告会话。
   * 直接进入 preview 阶段并打开右栏，供 PreviewStage 重新生成/展示 HTML 报告。
   */
  restoreFromReport: (input: {
    topic: string
    language?: string
    industryId?: string
    model?: string
    synthesis: string
    sourceUrls: string[]
  }) => void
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
      // Gemini 双栏（2026-08-30）：盘问/方案在左栏对话流内交互，右栏先不打开。
      // 右栏仅在进入 stream/preview 阶段时自动展开（见 setStage needsPanel）。
      expanded: false,
      session: {
        sessionId:
          typeof crypto !== "undefined" && "randomUUID" in crypto
            ? crypto.randomUUID()
            : `studio_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
        topic: input.topic,
        language: input.language,
        industryId: input.industryId,
        model: input.model,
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
    set((s) => {
      if (s.session === null) return s
      // Gemini 双栏（2026-08-30）：进入 stream（检索）/ preview（报告）时自动打开右栏，
      // clarify（盘问）/ plan（方案）在左栏对话流内交互，右栏保持关闭。
      const needsPanel = stage === "stream" || stage === "preview"
      return {
        stage,
        expanded: needsPanel ? true : s.expanded,
      }
    }),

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
      void degraded
      const cleanSynthesis = stripOuterCodeFence(synthesis)
      // 修复（2026-08-30）：不再丢弃 sourceUrls。保存到 stream.sources（供引用/渲染），
      // 并在 markdownSynthesis 末尾拼接"## 参考来源"列表——深研报告必须有溯源。
      const sources = Array.isArray(sourceUrls) ? sourceUrls : []
      const sourceBlock = sources.length > 0
        ? "\n\n---\n\n## 参考来源\n\n" +
          sources.slice(0, 40).map((url: string) => {
            let display = url
            try {
              const p = new URL(url)
              display = p.hostname + (p.pathname !== "/" ? p.pathname : "")
            } catch { /* 保持原始 url */ }
            return `- [${display}](${url})`
          }).join("\n")
        : ""
      const synthesisWithSources = `${cleanSynthesis}${sourceBlock}`
      return {
        session: {
          ...s.session,
          stream: {
            ...s.session.stream,
            subQueries: s.session.stream?.subQueries ?? [],
            foundSources: s.session.stream?.foundSources ?? [],
            completedSubQueries: s.session.stream?.completedSubQueries ?? [],
            synthesis: cleanSynthesis,
            sources,
            totalDurationMs,
            mode,
          },
          // 同步写入 preview.markdownSynthesis（含来源列表），便于 Stage 4 直接消费
          preview: {
            ...(s.session.preview ?? { markdownSynthesis: "" }),
            markdownSynthesis: synthesisWithSources,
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

  restoreFromReport: ({ topic, language, industryId, model, synthesis, sourceUrls }) =>
    set(() => {
      const sources = Array.isArray(sourceUrls) ? sourceUrls : []
      const sourceBlock = sources.length > 0
        ? "\n\n---\n\n## 参考来源\n\n" +
          sources.slice(0, 40).map((url: string) => {
            let display = url
            try {
              const p = new URL(url)
              display = p.hostname + (p.pathname !== "/" ? p.pathname : "")
            } catch { /* 保持原始 url */ }
            return `- [${display}](${url})`
          }).join("\n")
        : ""
      // 防重复：报告折叠卡片 payload 里的 synthesis 已带"## 参考来源"（来自 markdownSynthesis），
      // 若再次拼接会生成两份来源列表。已含该标题时原样保留。
      const markdownSynthesis = synthesis.includes("## 参考来源") ? synthesis : `${synthesis}${sourceBlock}`
      return {
        isOpen: true,
        stage: "preview",
        expanded: true,
        session: {
          sessionId:
            typeof crypto !== "undefined" && "randomUUID" in crypto
              ? crypto.randomUUID()
              : `studio_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
          topic,
          language,
          industryId,
          model,
          stream: {
            subQueries: [],
            foundSources: [],
            completedSubQueries: [],
            synthesis,
            sources,
          },
          preview: {
            markdownSynthesis,
            htmlLoading: false,
            htmlError: undefined,
          },
          _restored: true,
        },
      }
    }),
}))

// ─── 类型辅助：快速取出 store 中的关键字段 ─────────────────────────

/** 顶层非 selector 读取（避免 useEffect 中订阅整个 store 触发重渲染） */
export const getResearchStudioStore = () => useResearchStudioStore.getState()

/**
 * 处理 SSE 事件 payload 的统一分发入口（被 StreamStage useEffect 调用）。
 *
 * 修复（2026-08-30）：Python `/research/stream` 输出 snake_case 字段
 * （sub_queries / source_urls / total_duration_ms / sources_count），而契约类型是 camelCase。
 * 直接解析后 switch(event.subQueries) 读不到 → 全部 undefined，导致子问题进度/来源/完成全部失效，
 * UI 只显示增长的数字让人以为"无限检索"。
 * 这里先做 snake_case→camelCase 规范化，再分发给 store，一次解决字段不匹配。
 */
export function dispatchStreamEvent(event: ResearchStreamEvent): void {
  const store = getResearchStudioStore()
  const e = normalizeStreamEvent(event)
  switch (e.event) {
    case "plan_ready":
      // 契约 subQueries 上限 5，前端兜底截断防超量子问题（防"17个子问题"回归）
      store.setSubQueries(Array.isArray(e.subQueries) ? e.subQueries.slice(0, 5) : [])
      break
    case "source_found":
      store.appendFoundSource(e)
      break
    case "sub_query_done":
      store.markSubQueryDone(e.subQuery, e.durationMs)
      break
    case "aggregator_done":
      store.setSynthesis({
        synthesis: e.synthesis,
        sourceUrls: e.sourceUrls,
        totalDurationMs: e.totalDurationMs,
        mode: e.mode,
        degraded: e.degraded,
      })
      break
    case "error":
      store.setStreamError({ code: e.code, message: e.message })
      break
    case "done":
      // aggregator_done 已自动切到 preview，done 仅作收尾标记（当前无 UI 消费）
      break
  }
}

/** snake_case → camelCase 键映射（Python SSE 字段与契约类型对齐） */
function normalizeStreamEvent(event: ResearchStreamEvent): ResearchStreamEvent {
  const raw = event as unknown as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(raw)) {
    const camelKey = k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())
    out[camelKey] = v
  }
  return out as unknown as ResearchStreamEvent
}
