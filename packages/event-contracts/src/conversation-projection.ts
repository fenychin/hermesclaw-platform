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
export const CONVERSATION_PROJECTION_VERSION = "1.3.0"

// ============================================================
// 7 类 ConversationBlock（最小投影契约 + PR-2 skill_activity + PR-3 agent_activity + PR-3B evaluation_summary）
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
 * skill_activity block —— 技能调用活动投影（PR-2）。
 *
 * 把既有内外部 Skill 调用显示为有状态、可审计、可追溯的运行步骤。
 * 只持有引用 ID 和聚合统计，不持有工具参数、输出原文、MCP payload 或内部推理。
 *
 * 禁止字段（红线）：input, rawPrompt, toolArguments, connectorPayload,
 *   rawOutput, errorMessage, reasoning, apiKey, receiptPayload
 *
 * 如果需要向用户呈现 Skill 输出，输出应经 Hermes 处理为：
 * - answer block：可安全展示的自然语言结论
 * - code block：安全、独立的代码交付物
 * - execution_summary：可追溯的执行总结引用
 */
export const SkillActivityBlockSchema = z.object({
  kind: z.literal("skill_activity"),
  /** 调用实例 ID（关联 StepRun.stepId，唯一标识本次调用） */
  invocationId: IdSchema,
  /** 技能 ID（关联 Skill.id） */
  skillId: IdSchema,
  /** 技能可读名称（从 Skill.name 派生，不含敏感配置） */
  label: z.string(),
  /** 调用状态 */
  status: z.enum([
    "queued",     // 已排队，尚未开始
    "running",    // 正在执行
    "completed",  // 成功完成
    "failed",     // 执行失败
    "blocked",    // 被审批/策略阻断
    "degraded",   // 降级执行（部分成功或回退）
  ]),
  /** 开始时间（ISO 8601） */
  startedAt: z.string().optional(),
  /** 完成时间（ISO 8601） */
  completedAt: z.string().optional(),
  /** 执行时长（毫秒） */
  durationMs: z.number().int().nonnegative().optional(),
  /** 执行证据聚合（不含原始 payload） */
  evidence: z.object({
    /** ExecutionEvent 数量（只统计条数，不含 payload） */
    eventCount: z.number().int().nonnegative(),
    /** 回执完整性（none 无回执 / partial 部分成功 / complete 全部成功） */
    receiptCompleteness: z.enum(["none", "partial", "complete"]),
    /** 关联的 ExecutionSummary ID（如有，前端可拉取详情） */
    executionSummaryId: IdSchema.optional(),
  }),
  /** 审计追溯 ID（用于跳转审计详情页） */
  auditTraceId: z.string(),
}).strict() // strict: 拒绝禁止字段（toolArguments/rawOutput/errorMessage/connectorPayload 等）
export type SkillActivityBlock = z.infer<typeof SkillActivityBlockSchema>

/**
 * agent_activity block —— 多 Agent 协作活动投影（PR-3）。
 *
 * 让用户看见 Hermes 如何将任务拆分、委派、并行/串行执行、汇聚与评估。
 * 每个 SubAgentTask 生成一个 agent_activity block，展示该 Agent 的职责、状态、耗时和受控证据。
 *
 * 禁止字段（红线）：systemPrompt, agentMessage.content, handoffPrompt,
 *   modelReasoning, toolArguments, memoryPayload, rawEvaluation, rawError
 */
export const AgentActivityBlockSchema = z.object({
  kind: z.literal("agent_activity"),
  /** 编排会话 ID（关联 OrchestrationSession.sessionId） */
  orchestrationSessionId: IdSchema,
  /** 子 Agent 任务 ID（关联 SubAgentTask.taskId） */
  subAgentTaskId: IdSchema,
  /** Agent ID（关联 Agent.id） */
  agentId: IdSchema,
  /** Agent 可读名称（从 Agent.name 派生） */
  label: z.string(),
  /** Agent 职责（从 Agent.role 派生，不含 systemPrompt） */
  role: z.string(),
  /** 调用状态 */
  status: z.enum([
    "queued",     // 已排队，尚未开始
    "running",    // 正在执行
    "completed",  // 成功完成
    "failed",     // 执行失败
    "blocked",    // 被审批/策略阻断
    "degraded",   // 降级执行（部分成功或回退）
  ]),
  /** 协作模式（sequential 串行 / parallel 并行 / conditional 条件） */
  handoffMode: z.enum(["sequential", "parallel", "conditional"]),
  /** 执行时长（毫秒） */
  durationMs: z.number().int().nonnegative().optional(),
  /** 执行证据聚合（不含原始 payload） */
  evidence: z.object({
    /** 已完成 StepRun 数量 */
    completedStepCount: z.number().int().nonnegative(),
    /** 总 StepRun 数量 */
    totalStepCount: z.number().int().nonnegative(),
    /** 回执完整性 */
    receiptCompleteness: z.enum(["none", "partial", "complete"]),
    /** 评估状态（如有 Evaluator 介入） */
    evaluationStatus: z.enum(["pending", "passed", "failed"]).optional(),
  }),
  /** 审计追溯 ID */
  auditTraceId: z.string(),
}).strict() // strict: 拒绝禁止字段（systemPrompt/handoffPrompt/modelReasoning 等）
export type AgentActivityBlock = z.infer<typeof AgentActivityBlockSchema>

/**
 * evaluation_summary block —— 评估报告摘要投影（PR-3B）。
 *
 * 把 Hermes 的 EvaluationReport / EvalRuleSet 输出投影为最小的、可审计的摘要。
 * 只展示结论、状态、评分范围、规则统计、证据完整性和建议的下一控制动作。
 *
 * 禁止字段（红线）：rawRuleDefinition, rulePrompt, modelReasoning, rawEvidence,
 *   connectorPayload, receiptPayload, agentMessage, errorStack, internalScoreExplanation
 *
 * recommendedAction=approve：只显示审批建议，必须由人类通过 ApprovalCheckpoint 决定；
 * recommendedAction=rollback：只提出回滚建议，不能由 UI 或 Evaluation block 自动执行；
 * evidenceCompleteness 不是 complete：评价可标记 needs_review，但不能表示"可安全交付"。
 */
export const EvaluationSummaryBlockSchema = z.object({
  kind: z.literal("evaluation_summary"),
  /** 评估报告 ID（关联 EvaluationReport.reportId） */
  evaluationReportId: IdSchema,
  /** 可读标签（如"质量评估"或"交付评估"） */
  label: z.string(),
  /** 评估状态 */
  status: z.enum([
    "pending",       // 评估进行中或尚未生成
    "passed",        // 评估通过
    "failed",        // 评估失败
    "needs_review",  // 需人工复核（证据不完整或边界情况）
    "unavailable",   // 评估不可用（报告未生成或查询失败）
  ]),
  /** 评分（含值和量程） */
  score: z
    .object({
      /** 评分值 */
      value: z.number(),
      /** 量程最小值 */
      min: z.number(),
      /** 量程最大值 */
      max: z.number(),
    })
    .optional(),
  /** 规则统计 */
  rules: z.object({
    /** 评估的规则总数 */
    evaluated: z.number().int().nonnegative(),
    /** 通过的规则数 */
    passed: z.number().int().nonnegative(),
    /** 失败的规则数 */
    failed: z.number().int().nonnegative(),
  }),
  /** 证据完整性 */
  evidenceCompleteness: z.enum(["none", "partial", "complete"]),
  /** 建议的下一控制动作 */
  recommendedAction: z.enum([
    "none",      // 无需额外动作（评估通过）
    "review",    // 需人工复核
    "propose",   // 需提出修正提案
    "approve",   // 需审批（高风险 remediation）
    "rollback",  // 建议回滚
  ]),
  /** 审计追溯 ID */
  auditTraceId: z.string(),
}).strict() // strict: 拒绝禁止字段（rawRuleDefinition/rulePrompt/modelReasoning/rawEvidence 等）
export type EvaluationSummaryBlock = z.infer<typeof EvaluationSummaryBlockSchema>

/**
 * ConversationBlock —— 7 类 block 的 discriminated union。
 *
 * 第三步最小投影契约：4 类基础 block。
 * PR-2 扩展：新增 skill_activity block（技能调用活动投影）。
 * PR-3 扩展：新增 agent_activity block（多 Agent 协作活动投影）。
 * PR-3B 扩展：新增 evaluation_summary block（评估报告摘要投影）。
 */
export const ConversationBlockSchema = z.discriminatedUnion("kind", [
  AnswerBlockSchema,
  CodeBlockSchema,
  ExecutionSummaryBlockSchema,
  RedactedNoticeBlockSchema,
  SkillActivityBlockSchema,
  AgentActivityBlockSchema,
  EvaluationSummaryBlockSchema,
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
