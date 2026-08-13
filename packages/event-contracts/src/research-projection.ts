import { z } from "zod"
import {
  IdSchema,
  RiskLevelSchema,
  TimestampSchema,
  VersionSchema,
} from "./shared"
import {
  SearchAccessModeSchema,
  SearchSourceKindSchema,
} from "./search"

/**
 * 研究上下文投影契约版本。
 */
export const RESEARCH_PROJECTION_VERSION = "1.0.0"

/**
 * 证据上下文条目（SEARCH-V3-#C7）。
 * 受严格限制的单条证据，供对话模型与 UI 消费。
 * excerpt 有明确上限，防止无限拼接 systemContext。
 */
export const EvidenceContextItemSchema = z.object({
  /** 证据 ID（关联 SearchEvidencePack.resultSnippets[i]）。 */
  evidenceId: IdSchema,
  /** 来源 URL。 */
  url: z.string().url(),
  /** 标题。 */
  title: z.string().min(1),
  /** 来源类型（区分已抓取正文与索引摘要）。 */
  sourceKind: SearchSourceKindSchema,
  /** 访问模式。 */
  accessMode: SearchAccessModeSchema,
  /** 摘录（有明确上限，默认 ≤ 1000 字符）。 */
  excerpt: z.string().min(1),
  /** 相关性评分 0-1。 */
  relevanceScore: z.number().min(0).max(1),
  /** 抓取时刻。 */
  capturedAt: TimestampSchema,
})
export type EvidenceContextItem = z.infer<typeof EvidenceContextItemSchema>

/**
 * 引擎尝试投影（SEARCH-V3-#C7）。
 * UI 展示降级链所需的最小信息。
 */
export const EngineAttemptProjectionSchema = z.object({
  engineId: z.string().min(1),
  outcome: z.enum(["success", "failure"]),
  durationMs: z.number().int().nonnegative(),
  failureReason: z.string().optional(),
  cacheHit: z.boolean(),
})
export type EngineAttemptProjection = z.infer<typeof EngineAttemptProjectionSchema>

/**
 * 预算消耗投影（SEARCH-V3-#C7）。
 */
export const BudgetProjectionSchema = z.object({
  plannedTokens: z.number().int().nonnegative(),
  actualTokens: z.number().int().nonnegative().optional(),
  connectorCalls: z.number().int().nonnegative(),
  cacheHits: z.number().int().nonnegative(),
})
export type BudgetProjection = z.infer<typeof BudgetProjectionSchema>

/**
 * 研究上下文投影（SEARCH-V3-#C7）。
 * Hermes 消费 SearchExecutionSummary 后生成，供对话 LLM 与 UI 消费。
 *
 * 设计原则：
 * - 只将高相关 evidence excerpt 提供给对话模型（不注入原始 HTML/cookie）
 * - 每个 excerpt 有严格上限，总上下文不超过可配置预算
 * - 区分 page-content 与 indexed-snippet，要求 LLM 引用 URL 时区分
 * - UI 可展示完整投影（traceId/状态/引擎/降级/审批/预算）
 *
 * 三域归属：Hermes Control Kernel 生成，apps/web 集成层消费。
 */
export const ResearchContextProjectionSchema = z.object({
  /** 追踪 ID。 */
  traceId: IdSchema,
  /** 任务 ID。 */
  taskId: IdSchema,
  /** 工作流运行 ID。 */
  workflowRunId: IdSchema,
  /** 最终状态。 */
  status: z.enum(["success", "partial", "failed", "degraded"]),
  /** 引擎尝试记录。 */
  engineAttempts: z.array(EngineAttemptProjectionSchema),
  /** 证据条目（已去重、压缩、按相关性排序）。 */
  evidence: z.array(EvidenceContextItemSchema),
  /** 预算消耗。 */
  budget: BudgetProjectionSchema,
  /** 审批状态。 */
  approvalStatus: z.enum(["not_required", "pending", "approved", "rejected", "expired"]),
  /** 风险等级。 */
  riskLevel: RiskLevelSchema,
  /** 人类可读的降级说明（如有）。 */
  degradationNote: z.string().optional(),
  /** 投影生成时刻。 */
  projectedAt: TimestampSchema,
  /** 契约版本。 */
  version: VersionSchema,
})
export type ResearchContextProjection = z.infer<typeof ResearchContextProjectionSchema>
