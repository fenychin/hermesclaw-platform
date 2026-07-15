/**
 * PR-3 — 研究报告工作流 runtime 契约
 *
 * 与 @hermesclaw/event-contracts 的其它契约并行：所有入参/中间产物都有 zod 模式。
 * 关联 schema:
 *   - ResearchRequestInput  → POST /api/research/start 入参
 *   - ResearchPlan         → research.plan.create 节点产物
 *   - ResearchEvidenceItem → EvidencePack 单元
 *   - ResearchEvidencePack → evidence.acquire 节点最终态
 *   - ResearchWorkflowStatus → workflow run 主状态机
 *   - ResearchRunResult    → 同步响应(GET /api/research/status 也会复用)
 *
 * 严格遵循:
 *   - 字面量 enum 不用 "as const 数组" 风格——用 z.enum([...])
 *   - 所有 string max=1 MB 字符,array 限长,防 LLM/UI 注入
 *   - 不重写 @hermesclaw/event-contracts/src/search.ts(PR-1 已有)
 */

import { z } from "zod"

// ===== ResearchRequestInput (POST /api/research/start 入参) =====

export const ResearchAudienceSchema = z.enum([
  "executive",
  "operator",
  "analyst",
])
export type ResearchAudience = z.infer<typeof ResearchAudienceSchema>

export const ResearchPurposeSchema = z.enum([
  "decision",
  "comparison",
  "briefing",
  "due_diligence",
])
export type ResearchPurpose = z.infer<typeof ResearchPurposeSchema>

export const ResearchDepthSchema = z.enum(["quick", "standard", "deep"])
export type ResearchDepth = z.infer<typeof ResearchDepthSchema>

export const ResearchLocaleSchema = z.enum(["zh-CN", "en-US"])
export type ResearchLocale = z.infer<typeof ResearchLocaleSchema>

export const ResearchChartPolicySchema = z.enum(["evidence-only", "disabled"])
export type ResearchChartPolicy = z.infer<typeof ResearchChartPolicySchema>

export const ResearchAutomationLevelSchema = z.enum(["L1", "L2", "L3", "L4"])
export type ResearchAutomationLevelInput = z.infer<
  typeof ResearchAutomationLevelSchema
>

export const ResearchRiskLevelSchema = z.enum([
  "low",
  "medium",
  "high",
  "critical",
])
export type ResearchRiskLevelInput = z.infer<typeof ResearchRiskLevelSchema>

export const ResearchRequestInputSchema = z.object({
  query: z.string().min(2).max(500),
  audience: ResearchAudienceSchema,
  purpose: ResearchPurposeSchema,
  depth: ResearchDepthSchema,
  locale: ResearchLocaleSchema,
  industryId: z.string().min(1).max(64).optional(),
  reportProfileId: z.string().min(1).max(128).optional(),
  chartPolicy: ResearchChartPolicySchema,
  automationLevel: ResearchAutomationLevelSchema,
  riskLevel: ResearchRiskLevelSchema,
  /**
   * 幂等键,默认生成 uuid。重复提交同 idempotencyKey 不重开 workflow。
   * (任务清单 §测试:idempotency key 防止重复执行)
   */
  idempotencyKey: z.string().min(1).max(128).optional(),
})
export type ResearchRequestInput = z.infer<typeof ResearchRequestInputSchema>

// ===== ResearchPlan (research.plan.create 节点产物) =====

export const ResearchSectionPlanSchema = z.object({
  heading: z.string().min(1).max(120),
  question: z.string().min(1).max(280),
  evidenceIds: z.array(z.string().min(1).max(128)).min(0).max(20),
})
export type ResearchSectionPlan = z.infer<typeof ResearchSectionPlanSchema>

export const ResearchChartCandidateSchema = z.object({
  question: z.string().min(1).max(280),
  requiredMetrics: z.array(z.string().min(1).max(80)).min(0).max(20),
  evidenceIds: z.array(z.string().min(1).max(128)).min(0).max(20),
})
export type ResearchChartCandidate = z.infer<
  typeof ResearchChartCandidateSchema
>

export const ResearchPlanSchema = z.object({
  answerTarget: z.string().min(1).max(500),
  audience: ResearchAudienceSchema,
  requiredEvidenceTypes: z
    .array(z.string().min(1).max(80))
    .min(0)
    .max(20),
  sectionPlan: z.array(ResearchSectionPlanSchema).min(1).max(10),
  comparisonNeeded: z.boolean(),
  chartCandidates: z.array(ResearchChartCandidateSchema).min(0).max(10),
  risks: z.array(z.string().min(1).max(500)).min(0).max(20),
})
export type ResearchPlan = z.infer<typeof ResearchPlanSchema>

// ===== ResearchEvidenceItem + ResearchEvidencePack =====

export const ResearchEvidenceItemSchema = z.object({
  evidenceId: z.string().min(1).max(128),
  sourceId: z.string().min(1).max(128),
  url: z.string().url().max(2048),
  title: z.string().min(1).max(500),
  publisher: z.string().max(200).optional(),
  publishedAt: z.string().max(64).optional(),
  snippet: z.string().min(1).max(5000),
  extractedFacts: z.array(z.string().min(1).max(500)).min(0).max(20),
  credibility: z.number().min(0).max(1),
  capturedAt: z.string().min(1).max(64),
  receiptId: z.string().min(1).max(128).optional(),
  artifactId: z.string().min(1).max(128).optional(),
})
export type ResearchEvidenceItem = z.infer<typeof ResearchEvidenceItemSchema>

export const ResearchEvidencePackSchema = z.object({
  workflowRunId: z.string().min(1).max(128),
  items: z.array(ResearchEvidenceItemSchema),
  /** 该 evidence pack 是否含任何成功 receipt(无则只能 evidence-insufficient 降级) */
  hasSuccessReceipt: z.boolean(),
  /** OpenClaw 失败计数,EvidencePack 至少有 N 个失败时进入降级路径 */
  failureCount: z.number().int().min(0),
  capturedAt: z.string().min(1).max(64),
})
export type ResearchEvidencePack = z.infer<typeof ResearchEvidencePackSchema>

// ===== ResearchWorkflowStatus / ResearchRunResult =====

export const ResearchWorkflowStatusSchema = z.enum([
  "pending",
  "running",
  "awaiting_approval",
  "completed",
  "needs-review",
  "degraded",
  "blocked",
  "failed",
])
export type ResearchWorkflowStatus = z.infer<
  typeof ResearchWorkflowStatusSchema
>

export const ResearchRunResultSchema = z.object({
  taskId: z.string().min(1).max(128),
  workflowRunId: z.string().min(1).max(128),
  traceId: z.string().min(1).max(128),
  status: ResearchWorkflowStatusSchema,
  reportId: z.string().min(1).max(128).optional(),
  reportRevision: z.string().min(1).max(64).optional(),
  qualityStatus: z
    .enum(["pending", "passed", "needs-review", "needs-rewrite", "degraded"])
    .optional(),
  qualityScore: z.number().min(0).max(1).optional(),
  qualityIssues: z
    .array(
      z.object({
        code: z.string().min(1).max(64),
        severity: z.enum(["low", "medium", "high"]),
        detail: z.string().min(1).max(500),
        targetId: z.string().max(64).optional(),
      }),
    )
    .max(50)
    .optional(),
  approvalCheckpointId: z.string().min(1).max(128).optional(),
  failureReason: z.string().max(2000).optional(),
  executionSummaryId: z.string().min(1).max(128).optional(),
  evaluationReportId: z.string().min(1).max(128).optional(),
  /** 0 表示未 rewrite;1 表示已 rewrite(上限) */
  rewriteCount: z.number().int().min(0).max(1),
  previousRevisionId: z.string().min(1).max(128).optional(),
})
export type ResearchRunResult = z.infer<typeof ResearchRunResultSchema>

// ===== RewriteAttempt — 上下文 / 状态 =====

export const RewriteAttemptSchema = z.object({
  reportId: z.string().min(1).max(128),
  workflowRunId: z.string().min(1).max(128),
  rewriteCount: z.number().int().min(0).max(1),
  /** 一次上限保护 — 任何重入时若 true 直接抛 blocked */
  rewriteAttempted: z.boolean(),
  /** rewrite 前的 EvaluationReport.issues,供 rewrite 节点参考 */
  originalIssues: z
    .array(
      z.object({
        code: z.string().min(1).max(64),
        severity: z.enum(["low", "medium", "high"]),
        detail: z.string().min(1).max(500),
        targetId: z.string().max(64).optional(),
      }),
    )
    .max(50),
  /** EvidencePack 引用白名单 — rewrite 引用必须 ⊆ 此集合 */
  evidenceWhiteList: z.array(z.string().min(1).max(128)),
})
export type RewriteAttempt = z.infer<typeof RewriteAttemptSchema>

// ===== QualityIssue (与 ResearchRunResult qualityIssues 一致) =====

export const QualityIssueSchema = z.object({
  code: z.string().min(1).max(64),
  severity: z.enum(["low", "medium", "high"]),
  detail: z.string().min(1).max(500),
  targetId: z.string().max(64).optional(),
})
export type QualityIssue = z.infer<typeof QualityIssueSchema>
