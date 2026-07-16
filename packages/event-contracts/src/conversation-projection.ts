import { z } from "zod"
import {
  IdSchema,
  TimestampSchema,
  VersionSchema,
} from "./shared"

/**
 * 对话投影契约版本。
 *
 * 方案 A：Hermes ConversationProjection —— Typed Blocks 架构。
 * 取代"所有消息保存为单一 content: string"的旧模式，
 * 把 LLM 文本、代码、执行摘要、脱敏通知分流为结构化 block。
 *
 * 设计原则（用户红线）：
 * - 前端不根据字符串猜测执行事实
 * - OpenClaw 事件不直接渲染进 Markdown
 * - 模型 reasoning 不当作用户内容
 * - 只持有引用 ID（summaryId / reasonCode），不持有完整执行数据
 *   前端通过引用 ID 调用受控 API 拉取详情
 */
export const CONVERSATION_PROJECTION_VERSION = "1.0.0"

// ============================================================
// 4 类 ConversationBlock（最小投影契约）
// ============================================================

/**
 * answer block —— LLM 生成的自然语言回答（Markdown 文本）。
 *
 * 这是唯一允许承载 Markdown 文本的 block 类型。
 * 由 Streamdown 渲染，不包含执行事实/日志/reasoning。
 */
export const AnswerBlockSchema = z.object({
  kind: z.literal("answer"),
  /** Markdown 文本（Streamdown 渲染） */
  markdown: z.string(),
})
export type AnswerBlock = z.infer<typeof AnswerBlockSchema>

/**
 * code block —— 独立代码块（非 answer 内的行内代码）。
 *
 * 当代码需要作为独立交付物展示（而非 answer 的一部分）时使用。
 */
export const CodeBlockSchema = z.object({
  kind: z.literal("code"),
  /** 代码内容 */
  code: z.string(),
  /** 语言标识（用于语法高亮，可选） */
  language: z.string().optional(),
})
export type CodeBlock = z.infer<typeof CodeBlockSchema>

/**
 * execution_summary block —— 执行摘要引用。
 *
 * 只持有 summaryId，不持有完整执行数据。
 * 前端通过 summaryId 调用受控 API 拉取执行详情（步骤/回执/审计）。
 *
 * 取代旧模式：把 workflowRunId / 节点 outputData JSON 塞进 content。
 */
export const ExecutionSummaryBlockSchema = z.object({
  kind: z.literal("execution_summary"),
  /** 执行摘要 ID（关联 ExecutionSummary 或 WorkflowRun） */
  summaryId: IdSchema,
})
export type ExecutionSummaryBlock = z.infer<typeof ExecutionSummaryBlockSchema>

/**
 * redacted_notice block —— 脱敏通知。
 *
 * 当内容因安全策略被阻断/脱敏/降级时，用此 block 通知用户。
 * reasonCode 是机器可读的脱敏原因代码，前端据此展示对应的用户可读说明。
 *
 * 取代旧模式：把 checkpointId / 审批状态塞进 content 字符串。
 */
export const RedactedNoticeBlockSchema = z.object({
  kind: z.literal("redacted_notice"),
  /** 脱敏原因代码（如 approval_required / internal_log_redacted / reasoning_hidden） */
  reasonCode: z.string(),
})
export type RedactedNoticeBlock = z.infer<typeof RedactedNoticeBlockSchema>

/**
 * ConversationBlock —— 4 类 block 的 discriminated union。
 *
 * 第三步最小投影契约：仅这 4 类。
 * 后续才逐步增加结构化表格、receipt、approval、artifact。
 */
export const ConversationBlockSchema = z.discriminatedUnion("kind", [
  AnswerBlockSchema,
  CodeBlockSchema,
  ExecutionSummaryBlockSchema,
  RedactedNoticeBlockSchema,
])
export type ConversationBlock = z.infer<typeof ConversationBlockSchema>

// ============================================================
// ProjectionMeta —— UI 元信息（PR-1B）
// ============================================================

/**
 * 投影 UI 元信息 —— 由后端投影服务填充，前端不再从消息推导。
 *
 * 解决"页面无法完整回答：当前输入是什么、AI 决策是什么、
 * 执行证据是什么、人工控制点是什么"的问题。
 *
 * 所有字段可选：纯文本对话无执行事实时全部为 undefined。
 */
export const ProjectionMetaSchema = z.object({
  /** 自动化授权等级（L1 全自动 ~ L4 人工确认） */
  automationLevel: z.enum(["L1", "L2", "L3", "L4"]).optional(),
  /** 风险等级 */
  riskLevel: z.enum(["low", "medium", "high", "critical"]).optional(),
  /** 审批状态 */
  approvalStatus: z
    .enum(["not_required", "pending", "approved", "rejected", "expired"])
    .optional(),
  /** 事件流状态 */
  eventStreamStatus: z
    .enum(["idle", "streaming", "completed", "failed"])
    .optional(),
  /** 回执完整性（none 无回执 / partial 部分成功 / complete 全部成功） */
  receiptCompleteness: z
    .enum(["none", "partial", "complete"])
    .optional(),
  /** 审计追溯 ID（用于跳转审计详情页） */
  auditTraceId: z.string().optional(),
})
export type ProjectionMeta = z.infer<typeof ProjectionMetaSchema>

// ============================================================
// ConversationProjection —— 聚合投影
// ============================================================

/**
 * 对话投影 —— 一条消息的结构化 block 数组 + 审计关联字段 + UI 元信息。
 *
 * Hermes 控制域生成，apps/web 集成层消费。
 * 前端按 blocks 顺序渲染，不再从 content 字符串猜测执行事实。
 *
 * 审计关联字段（taskId / workflowRunId / traceId）用于：
 * - 前端拉取执行详情（EvidenceCard / ReceiptCard / ApprovalCard）
 * - 审计追溯（AuditLog 串线）
 *
 * ProjectionMeta（PR-1B）提供 UI 元信息，前端不再从消息推导。
 */
export const ConversationProjectionSchema = z.object({
  /** 关联的消息 ID */
  messageId: IdSchema,
  /** 结构化 block 数组（按顺序渲染，至少 1 个 block） */
  blocks: z.array(ConversationBlockSchema).min(1, "blocks 不能为空"),
  /** 审计关联：任务 ID */
  taskId: IdSchema.optional(),
  /** 审计关联：工作流运行 ID */
  workflowRunId: IdSchema.optional(),
  /** 审计关联：端到端追踪 ID */
  traceId: z.string().optional(),
  /** UI 元信息（PR-1B）：执行/审批/风险/回执完整性等 */
  meta: ProjectionMetaSchema.optional(),
  /** 投影生成时刻 */
  projectedAt: TimestampSchema,
  /** 契约版本 */
  version: VersionSchema,
})
export type ConversationProjection = z.infer<typeof ConversationProjectionSchema>
