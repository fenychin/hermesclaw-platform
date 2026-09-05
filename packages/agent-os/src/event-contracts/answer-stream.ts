/**
 * Answer Stream Event Contract —— Hermes 回答 SSE 事件契约
 *
 * 落地 HermesClaw V3 第 1 批 D 节「SSE Contract」。
 * 域：Hermes（回答通道流式事件）。
 *
 * 设计原则：
 * - 所有 SSE 事件以 discriminatedUnion by `type` 定义，前端可类型安全地消费
 * - answer.started 必须为首事件，携带 governance 供前端立即渲染人工控制点
 * - answer.completed / answer.partial / answer.failed / answer.cancelled 为终事件
 * - 本批不实现 answer.execution.updated，但不得破坏后续扩展空间
 *
 * 事件序列约束（由 Orchestrator 保证，非 schema 强制）：
 *   answer.started
 *     → answer.status(planning|approval_required|composing|evaluating)
 *     → answer.delta* (按 sectionId 分块)
 *     → answer.completed | answer.partial | answer.failed | answer.cancelled
 *
 * 第 2 批新增 answer.cancelled（客户端断开 / AbortSignal 触发）。
 */
import { z } from "zod"
import {
  AnswerGovernanceSchema,
  AnswerViewModelSchema,
} from "./answer-composition"

/** 回答流事件版本（独立于 AnswerViewModel version）。 */
export const ANSWER_STREAM_VERSION = "1.0.0"

/**
 * 回答 SSE 事件 discriminatedUnion。
 *
 * 类型分支：
 * - answer.started：流开始，携带 answerId/traceId/governance
 * - answer.status：阶段状态更新（planning/approval_required/composing/evaluating/completed/partial/failed）
 * - answer.delta：增量内容（按 sectionId 分块）
 * - answer.completed：成功完成，携带完整 AnswerViewModel
 * - answer.partial：降级完成，携带 AnswerViewModel + reason
 * - answer.failed：失败，携带 error 对象
 *
 * 后续批次可扩展 answer.execution.updated 等新类型，不应破坏现有分支。
 */
export const AnswerStreamEventSchema = z.discriminatedUnion("type", [
  // 流开始：首事件
  z.object({
    type: z.literal("answer.started"),
    answerId: z.string().min(1),
    traceId: z.string().min(1),
    governance: AnswerGovernanceSchema,
  }),
  // 阶段状态更新
  z.object({
    type: z.literal("answer.status"),
    status: z.enum([
      "planning",
      "approval_required",
      "composing",
      "evaluating",
      "completed",
      "partial",
      "failed",
    ]),
    label: z.string().min(1).max(160),
  }),
  // 增量内容（按 section 分块）
  z.object({
    type: z.literal("answer.delta"),
    sectionId: z.string().min(1),
    delta: z.string().max(8_000),
  }),
  // 成功完成：终事件
  z.object({
    type: z.literal("answer.completed"),
    answer: AnswerViewModelSchema,
  }),
  // 降级完成：终事件
  z.object({
    type: z.literal("answer.partial"),
    answer: AnswerViewModelSchema,
    reason: z.string().min(1).max(500),
  }),
  // 失败：终事件
  z.object({
    type: z.literal("answer.failed"),
    error: z.object({
      code: z.string().min(1),
      message: z.string().min(1).max(500),
      retryable: z.boolean(),
    }),
  }),
  // 取消：终事件（第 2 批新增 — 客户端断开 / AbortSignal 触发）
  z.object({
    type: z.literal("answer.cancelled"),
    answerId: z.string().min(1),
    traceId: z.string().min(1),
    reason: z.string().min(1).max(500),
  }),
  // 思考过程增量（P2 新增 — 非终事件，供前端折叠卡流式展示）
  // 设计约束： Orchestrator 保证 reasoning 事件只出现在 planning/composing 阶段，
  // 不参与持久化快照（deltaBySection 同级别的临时状态）
  z.object({
    type: z.literal("answer.reasoning"),
    delta: z.string().max(8_000),
  }),
])
export type AnswerStreamEvent = z.infer<typeof AnswerStreamEventSchema>

// ─── 事件构造辅助类型（供 Orchestrator 使用） ──────────────────────────

export type AnswerStartedEvent = Extract<
  AnswerStreamEvent,
  { type: "answer.started" }
>
export type AnswerStatusEvent = Extract<
  AnswerStreamEvent,
  { type: "answer.status" }
>
export type AnswerDeltaEvent = Extract<
  AnswerStreamEvent,
  { type: "answer.delta" }
>
export type AnswerReasoningEvent = Extract<
  AnswerStreamEvent,
  { type: "answer.reasoning" }
>
export type AnswerCompletedEvent = Extract<
  AnswerStreamEvent,
  { type: "answer.completed" }
>
export type AnswerPartialEvent = Extract<
  AnswerStreamEvent,
  { type: "answer.partial" }
>
export type AnswerFailedEvent = Extract<
  AnswerStreamEvent,
  { type: "answer.failed" }
>
export type AnswerCancelledEvent = Extract<
  AnswerStreamEvent,
  { type: "answer.cancelled" }
>

/** 终事件类型集合（用于 Orchestrator 判断流是否结束）。 */
export type AnswerTerminalEvent =
  | AnswerCompletedEvent
  | AnswerPartialEvent
  | AnswerFailedEvent
  | AnswerCancelledEvent
