/**
 * PR-4 — ResearchReportProfile 契约（Hermes Control Kernel / 三域第一域）
 *
 * 这是 PR-4 任务清单§1 的契约定义:
 *   "ResearchReportProfile 是 Industry schema / capability contract"
 *   "ResearchReportV2 是 UI projection / report artifact"
 *   "TaskEnvelope / WorkflowRun 是 Hermes runtime contract"
 *   "SearchEvidenceRecord / ActionReceipt 是 OpenClaw execution contract"
 *
 * 设计要点:
 *  - profile **只描述** 行业偏好（章节模板、对比维度、图表规则、质量阈值）
 *  - profile **不得** 注入 raw prompt 原文、connector execution 指令
 *  - profile 字段都不引用 SearchReport V2 的内部字段（不耦合）
 *  - 由 event-contracts 统一 zod,industry-pack-sdk 装载 + 校验,hermes-kernel 消费
 */
import { z } from "zod"

// ====== Section Template ======
export const ResearchSectionTemplateSchema = z.object({
  id: z.string().min(1).max(64),
  heading: z.string().min(1).max(120),
  question: z.string().min(1).max(500),
  /** 该章节 takeaway 上限（防御性,LLM 可少不可多） */
  maxTakeaways: z.number().int().min(1).max(8).default(3),
})
export type ResearchSectionTemplate = z.infer<typeof ResearchSectionTemplateSchema>

// ====== Chart Rule ======
export const ResearchChartTypeSchema = z.enum(["bar", "line", "timeline", "matrix"])
export type ResearchChartType = z.infer<typeof ResearchChartTypeSchema>

export const ResearchChartRuleSchema = z.object({
  chartType: ResearchChartTypeSchema,
  /** 该 chart rule 要求的 metric 名称（用纯字符串,不绑 V2 schema 字段） */
  requiredMetrics: z.array(z.string().min(1).max(64)).min(1).max(8),
  /**
   * forbiddenWithoutEvidence: true 时,evidence 缺失 → 该 chart **不得** 出现在 V2 中
   * 这是 PR-4 任务清单§4 "受控图表策略" 的强制约束
   */
  forbiddenWithoutEvidence: z.boolean().default(true),
  /** 可选描述,审计可见 */
  rationale: z.string().max(240).optional(),
})
export type ResearchChartRule = z.infer<typeof ResearchChartRuleSchema>

// ====== Quality Rule ======
export const ResearchQualityRuleSeveritySchema = z.enum(["low", "medium", "high"])
export type ResearchQualityRuleSeverity = z.infer<typeof ResearchQualityRuleSeveritySchema>

export const ResearchQualityRuleSchema = z.object({
  /** 与 evaluator `QualityIssue.code` 对齐,但允许扩展 */
  code: z.string().min(1).max(64),
  /** 阈值（数值或字符串,如 "0.85" / ">=3"） */
  threshold: z.union([z.number(), z.string()]).optional(),
  severity: ResearchQualityRuleSeveritySchema.default("medium"),
  /** 当被违反时是否触发 needs-rewrite（默认 false,只影响 evaluator issue 输出） */
  triggersRewrite: z.boolean().default(false),
  rationale: z.string().max(240).optional(),
})
export type ResearchQualityRule = z.infer<typeof ResearchQualityRuleSchema>

// ====== Comparison Dimension ======
export const ResearchComparisonDimensionSchema = z.string().min(1).max(64)
export type ResearchComparisonDimension = z.infer<typeof ResearchComparisonDimensionSchema>

// ====== ResearchReportProfile ======
export const ResearchReportProfileSchema = z.object({
  /** profile 唯一 id（命名空间 + slug,如 `foreign-trade.executive-brief`） */
  id: z.string().min(3).max(96),
  /** semver-like 版本 */
  version: z.string().min(1).max(32),
  /** 给人看的标题 */
  title: z.string().min(1).max(120),
  /** 描述 */
  description: z.string().max(500).optional(),
  /** 适用意图(query 类别或 audience) */
  supportedIntents: z.array(z.string().min(1).max(64)).default([]),
  /** 默认受众 */
  defaultAudience: z.enum(["executive", "operator", "analyst"]).default("executive"),
  /** 章节模板（3-6 个,PR-1/2 V2 schema sections 上下限对齐） */
  sectionTemplates: z.array(ResearchSectionTemplateSchema).min(1).max(8),
  /** 对比维度（决定 comparisons[].columns 倾向） */
  comparisonDimensions: z.array(ResearchComparisonDimensionSchema).default([]),
  /** 图表规则 */
  chartRules: z.array(ResearchChartRuleSchema).default([]),
  /** 行业质量规则（叠加在通用 evaluator 上） */
  qualityRules: z.array(ResearchQualityRuleSchema).default([]),
  /** 信任阈值（evidence credibility 中位数下限） */
  credibilityThreshold: z.number().min(0).max(1).default(0.6),
  /** quality 分数阈值 */
  qualityPassScore: z.number().int().min(0).max(100).default(85),
  qualityReviewScore: z.number().int().min(0).max(100).default(75),
  /** chart 至少需 source 数 */
  chartMinSources: z.number().int().min(0).max(8).default(1),
  /** EvidencePack 至少需要的 receipt 数 */
  evidenceMinReceipts: z.number().int().min(0).max(20).default(1),
  /** 兼容 Hermes API 版本（semver range,如 "^0.12.0"） */
  compatibleHermesApi: z.string().min(1).max(32).default("^0.12.0"),
  /** 元数据 */
  createdAt: z.string().datetime().optional(),
  author: z.string().max(64).optional(),
})
export type ResearchReportProfile = z.infer<typeof ResearchReportProfileSchema>

// ====== Generic Profile（独立,不带行业字段） ======
export const GENERIC_RESEARCH_PROFILE: ResearchReportProfile = {
  id: "generic",
  version: "1.0.0",
  title: "Generic Research Profile",
  description: "无行业匹配时的兜底 profile,不含任何行业字段",
  supportedIntents: [],
  defaultAudience: "executive",
  sectionTemplates: [
    { id: "overview", heading: "概览", question: "本查询的核心问题是什么?", maxTakeaways: 3 },
    { id: "key-findings", heading: "关键发现", question: "证据支持了哪些关键结论?", maxTakeaways: 3 },
    { id: "evidence", heading: "证据链", question: "上述结论的可追溯证据是什么?", maxTakeaways: 3 },
    { id: "limitations", heading: "局限与待验证", question: "哪些结论仍需进一步验证?", maxTakeaways: 2 },
  ],
  comparisonDimensions: [],
  chartRules: [],
  qualityRules: [],
  credibilityThreshold: 0.6,
  qualityPassScore: 85,
  qualityReviewScore: 75,
  chartMinSources: 1,
  evidenceMinReceipts: 1,
  compatibleHermesApi: "^0.12.0",
  createdAt: new Date().toISOString(),
  author: "hermes-kernel",
}

// ====== Profile Resolution Output ======
export const ProfileResolutionReasonSchema = z.enum([
  "explicit-profileId",
  "industry-pack-match",
  "generic-fallback",
  "version-incompatible-fallback",
])
export type ProfileResolutionReason = z.infer<typeof ProfileResolutionReasonSchema>

export const ResearchProfileResolutionSchema = z.object({
  profile: ResearchReportProfileSchema,
  resolutionReason: ProfileResolutionReasonSchema,
  /** packId 与 packVersion(若来自 industry pack) */
  packId: z.string().optional(),
  packVersion: z.string().optional(),
  /** 解析过程中产生的告警(供 UI / audit 用) */
  warnings: z.array(z.string()).default([]),
  /** 当前 workspace 的 active snapshot(若有) */
  activeSnapshotId: z.string().optional(),
})
export type ResearchProfileResolution = z.infer<typeof ResearchProfileResolutionSchema>

// ====== Canary Thresholds（PR-4 任务清单§6 "初始阈值必须配置化、可审计"） ======
export const CanaryThresholdsConfigSchema = z.object({
  /** V2 validation 失败率上限 */
  validationFailureRate: z.number().min(0).max(1).default(0.30),
  /** presentationStatus=degraded 占比上限 */
  presentationDegradedRate: z.number().min(0).max(1).default(0.40),
  /** 无 evidence 支撑的 chart 占比上限 */
  unsupportedChartRate: z.number().min(0).max(1).default(0.20),
  /** quality passed 率下限 */
  qualityPassedRate: z.number().min(0).max(1).default(0.70),
  /** needs-review 率上限 */
  needsReviewRate: z.number().min(0).max(1).default(0.30),
  /** evidence reference 完整率下限(fact/inference 必带 evidenceRef) */
  evidenceReferenceCompleteness: z.number().min(0).max(1).default(0.85),
  /** workflow 失败率上限 */
  workflowFailureRate: z.number().min(0).max(1).default(0.20),
  /** 评估窗口(小时) */
  windowHours: z.number().int().min(1).max(168).default(24),
})
export type CanaryThresholdsConfig = z.infer<typeof CanaryThresholdsConfigSchema>

export const DEFAULT_CANARY_THRESHOLDS_CONFIG: CanaryThresholdsConfig = {
  validationFailureRate: 0.30,
  presentationDegradedRate: 0.40,
  unsupportedChartRate: 0.20,
  qualityPassedRate: 0.70,
  needsReviewRate: 0.30,
  evidenceReferenceCompleteness: 0.85,
  workflowFailureRate: 0.20,
  windowHours: 24,
}

// ====== Profile Proposal ======
export const ProfileProposalTypeSchema = z.enum([
  "research-report-profile",
  "evalrule",
  "workflowtemplate",
])
export type ProfileProposalType = z.infer<typeof ProfileProposalTypeSchema>

export const ResearchProfileProposalSchema = z.object({
  proposalId: z.string().min(1),
  packId: z.string().nullable(),
  profileId: z.string().min(1),
  newVersion: z.string().min(1),
  currentVersion: z.string().min(1),
  problemStatement: z.string().min(1).max(2000),
  evidence: z.unknown(),
  proposedChange: ResearchReportProfileSchema,
  riskAssessment: z.enum(["low", "medium", "high", "critical"]),
  estimatedImpact: z.string().min(1).max(1000),
  rollbackPlan: z.string().min(1).max(1000),
  requiresHumanApproval: z.boolean(),
  createdAt: z.string().datetime(),
  createdBy: z.string().min(1),
})
export type ResearchProfileProposal = z.infer<typeof ResearchProfileProposalSchema>

// ====== Snapshot ======
export const SnapshotStatusSchema = z.enum([
  "pending",
  "approved",
  "canary",
  "active",
  "superseded",
  "rolledback",
  "failed",
])
export type SnapshotStatus = z.infer<typeof SnapshotStatusSchema>

export const ResearchProfileSnapshotSchema = z.object({
  snapshotId: z.string().min(1),
  workspaceId: z.string().min(1),
  packId: z.string().nullable(),
  packVersion: z.string().nullable(),
  profileId: z.string().min(1),
  profileVersion: z.string().min(1),
  /** 完整 profile JSON,Snapshot 持快照,不受后续 pack 改动影响 */
  profileJson: ResearchReportProfileSchema,
  /** prompt 版本(plan/compose/eval/rewrite) */
  promptVersions: z.object({
    plan: z.string(),
    compose: z.string(),
    evaluator: z.string(),
    rewrite: z.string(),
  }),
  /** canary 阈值配置(可审计) */
  canaryThresholds: CanaryThresholdsConfigSchema,
  /** 状态 */
  status: SnapshotStatusSchema,
  activatedBy: z.string().nullable().optional(),
  activatedAt: z.string().datetime().nullable().optional(),
  previousSnapshotId: z.string().nullable().optional(),
  traceId: z.string().min(1),
  createdAt: z.string().datetime(),
})
export type ResearchProfileSnapshot = z.infer<typeof ResearchProfileSnapshotSchema>