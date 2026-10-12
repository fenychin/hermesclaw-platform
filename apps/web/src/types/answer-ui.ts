/**
 * Answer UI Projection 类型定义
 *
 * HermesClaw V3 第 3 批新增。
 * 域：UI Projection — AnswerViewModel / AnswerStreamEvent 的受限投影。
 *
 * 规则：
 * 1. AnswerCardMessage.answer 只能来自 answer.completed / answer.partial / GET AnswerRun recovery API
 * 2. stream.deltaBySection 只是临时状态，不得写入 conversation persistence
 * 3. UI 不得自行构造 AnswerViewModel
 * 4. UI 不得自行计算 riskLevel / automationLevel / approvalStatus / receiptCompleteness / auditTraceId
 * 5. AnswerStreamUiState.phase 只表示前端看到的流状态，最终治理以 answer.governance 为准
 * 6. 所有 UI projection 避免 any；旧 trace 隔离为 unknown
 */
import type { AnswerViewModel } from "@orrix/agent-os/event-contracts"

// ============================================================
// 消息类型分流
// ============================================================

/**
 * 新 Answer Runtime 消息 — 使用 AnswerMessageCard 渲染。
 * answer 字段在流式过程中为 undefined，收到终事件后填充。
 */
export type AnswerCardMessage = {
  kind: "answer-runtime"
  answerId: string
  conversationId: string
  messageId: string
  /** 最终 AnswerViewModel，流式中为 undefined */
  answer?: AnswerViewModel
  /** 流式状态 */
  stream: AnswerStreamUiState
  createdAt: Date
  /** 用户问题摘要（展示用） */
  userQuerySummary?: string
}

/**
 * 历史兼容消息 — 使用 MarkdownRenderer / DeliveryReportCard / ResearchReportCard 渲染。
 */
export type LegacyChatMessage = {
  kind: "legacy-chat"
  id: string
  role: "user" | "assistant"
  content: string
  contentType?: "delivery-report" | "research-report" | null
  /** 旧 trace，隔离为 unknown */
  trace?: unknown
  timestamp: Date
}

/**
 * 对话可渲染消息统一类型。
 * ConversationArea 按此类型分流渲染。
 */
export type ConversationRenderableMessage =
  | AnswerCardMessage
  | LegacyChatMessage

// ============================================================
// 流式状态
// ============================================================

/**
 * 前端流式阶段。
 * 仅表示前端看到的流状态，最终治理以 answer.governance 为准。
 */
export type AnswerStreamPhase =
  | "idle"
  | "planning"
  | "approval_required"
  | "composing"
  | "validating"
  | "evaluating"
  | "completed"
  | "partial"
  | "failed"
  | "cancelled"
  | "recovering"

/**
 * 流式 UI 状态。
 * deltaBySection 是临时状态，不写入持久化。
 */
export type AnswerStreamUiState = {
  phase: AnswerStreamPhase
  label: string | null
  answerId: string | null
  traceId: string | null
  /** 临时增量内容，按 sectionId 分块 */
  deltaBySection: Record<string, string>
  /** 最近一次收到 delta 的 section，仅用于临时预览聚焦 */
  activeSectionId?: string | null
  /**
   * 思考过程临时累积（P2 新增，answer.reasoning 事件）。
   * 与 deltaBySection 同级别：仅流式期间存在，终事件时清空，不写入持久化。
   */
  reasoning: string
  error: {
    code: string
    message: string
    retryable: boolean
  } | null
  startedAt: Date | null
  lastEventAt: Date | null
  /** 是否可恢复（SSE 断开且 answerId 存在时为 true） */
  recoverable: boolean
}

// ============================================================
// 恢复状态
// ============================================================

/**
 * 回答恢复状态。
 * SSE 中断后客户端尝试拉取快照的过程状态。
 */
export type AnswerRecoveryState =
  | { status: "idle" }
  | { status: "recovering" }
  | { status: "recovered"; answer: AnswerViewModel }
  | { status: "failed"; reason: string }

// ============================================================
// 初始状态工厂
// ============================================================

/**
 * 创建初始流式状态（idle）。
 */
export function createInitialStreamState(): AnswerStreamUiState {
  return {
    phase: "idle",
    label: null,
    answerId: null,
    traceId: null,
    deltaBySection: {},
    activeSectionId: null,
    reasoning: "",
    error: null,
    startedAt: null,
    lastEventAt: null,
    recoverable: false,
  }
}

/**
 * 创建 planning 阶段的初始流式状态（optimistic）。
 */
export function createPlanningStreamState(): AnswerStreamUiState {
  const now = new Date()
  return {
    phase: "planning",
    label: "正在接收请求",
    answerId: null,
    traceId: null,
    deltaBySection: {},
    activeSectionId: null,
    reasoning: "",
    error: null,
    startedAt: now,
    lastEventAt: now,
    recoverable: false,
  }
}
