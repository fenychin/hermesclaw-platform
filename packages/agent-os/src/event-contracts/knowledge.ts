import { z } from "zod"
import {
  IdSchema,
  RiskLevelSchema,
  TimestampSchema,
  VersionSchema,
} from "./shared"
import { ContextActorSchema } from "./context-security"

/**
 * Knowledge Evidence Plane 契约（KB-0）
 *
 * 落地 ORRIX 企业知识库「知识证据平面」Phase 0：锁定契约、威胁模型与测试门禁，
 * 防止后续 RAG 成为绕过 Hermes 治理的新入口。本文件只定义契约 schema，不实现
 * 任何检索、上传、索引或 UI（这些属于 KB-1 及之后）。
 *
 * 三域归属：Industry Pack Layer（Enterprise Knowledge Pack）+ Governance 投影。
 * - Hermes 只接收 KnowledgeAnswerWithEvidence 做策略裁决，不保存行业知识逻辑。
 * - OpenClaw 只执行连接器/OCR/ASR/对象存储，并回传 ExecutionEvent / ActionReceipt。
 * - 向量索引、关键词索引、图谱、OCR、ASR、视觉描述、Design Token 均为「派生物」，
 *   不是业务事实源；任何索引均可重建，不能成为唯一事实源。
 *
 * 治理强制字段（CLAUDE §2.2 Contract-First / AGENTS §3.3）：
 * - 所有契约对象必须携带 taskId / workflowRunId / tenantId / actor / auditTraceId。
 * - policySnapshotId 在「查询时」必须携带（检索/证据/评估路径）。
 *
 * 契约版本：1.0.0
 */
export const KNOWLEDGE_CONTRACT_VERSION = "1.0.0"

// ============================================================
// 枚举：资产种类 / 敏感级 / 资产状态
// ============================================================

/**
 * 知识资产种类。
 *
 * - document / image / video / audio：原始多模态资产
 * - brand_design_system：品牌设计系统（结构化知识域，非普通图片集合）
 * - design_tokens / brand_component_doc：品牌系统结构化子资产（KB-3 消费）
 *
 * 注意：这些 kind 只标识「原始资产」类型；OCR、ASR、视觉描述、Token、图谱等
 * 属于 KnowledgeDerivative（派生物），不属于 KnowledgeAssetKind。
 */
export const KnowledgeAssetKindSchema = z.enum([
  "document",
  "image",
  "video",
  "audio",
  "brand_design_system",
  "design_tokens",
  "brand_component_doc",
])
export type KnowledgeAssetKind = z.infer<typeof KnowledgeAssetKindSchema>

/**
 * 知识资产敏感级。
 *
 * - public：公开资料，可进入检索，基础审计
 * - internal：内部资料，需 ACL 过滤
 * - confidential：客户/合同/业务数据，需强 ACL + 审批
 * - restricted：密钥、个人身份、内部策略，默认不入索引，需审批
 *
 * 与 context-security 的 DataClassification（LLM 上下文分级）语义不同域：
 * DataClassification 控制「是否可进入 LLM 上下文」，KnowledgeSensitivity 控制
 * 「知识资产的检索与引用权限」，二者独立，禁止混用。
 */
export const KnowledgeSensitivitySchema = z.enum([
  "public",
  "internal",
  "confidential",
  "restricted",
])
export type KnowledgeSensitivity = z.infer<typeof KnowledgeSensitivitySchema>

// ============================================================
// P4 领域文档类型与结构化元数据 schema（标准化 / 结构化 / 可复用本体）
// ============================================================

/**
 * 领域文档类型（P4 知识本体）。
 *
 * - general：普通文档（无类型化元数据）
 * - contract：合同（当事人 / 生效日 / 到期日 / 金额 / 币种）
 * - meeting_minutes：会议纪要（日期 / 参会人 / 决议）
 * - working_paper：底稿（期间 / 主题 / 版本）
 *
 * docType 存于 KnowledgeAsset.metadata.docType；类型化元数据存于
 * metadata.docMeta，由 KNOWLEDGE_DOC_META_SCHEMAS 校验（API 层强制）。
 */
export const KnowledgeDocTypeSchema = z.enum([
  "general",
  "contract",
  "meeting_minutes",
  "working_paper",
])
export type KnowledgeDocType = z.infer<typeof KnowledgeDocTypeSchema>

/** 合同元数据 schema。 */
export const KnowledgeContractMetaSchema = z.object({
  counterparty: z.string().max(240).optional(),
  effectiveDate: z.string().max(40).optional(),
  expiryDate: z.string().max(40).optional(),
  amount: z.number().nonnegative().optional(),
  currency: z.string().max(8).optional(),
})

/** 会议纪要元数据 schema。 */
export const KnowledgeMeetingMinutesMetaSchema = z.object({
  meetingDate: z.string().max(40).optional(),
  attendees: z.array(z.string().max(120)).max(50).optional(),
  decisions: z.array(z.string().max(1000)).max(50).optional(),
})

/** 底稿元数据 schema。 */
export const KnowledgeWorkingPaperMetaSchema = z.object({
  period: z.string().max(40).optional(),
  subject: z.string().max(240).optional(),
  version: z.string().max(40).optional(),
})

/** docType → 元数据 schema 映射（API 层按 docType 校验 metadata.docMeta）。 */
export const KNOWLEDGE_DOC_META_SCHEMAS: Partial<
  Record<KnowledgeDocType, z.ZodTypeAny>
> = {
  contract: KnowledgeContractMetaSchema,
  meeting_minutes: KnowledgeMeetingMinutesMetaSchema,
  working_paper: KnowledgeWorkingPaperMetaSchema,
}

/**
 * 知识资产生命周期状态。
 *
 * 正向：draft → scanning → parsed → indexed → evaluated → approved → active
 * 异常/终止：failed（解析或扫描失败）、quarantined（注入/风险隔离，不入索引）、
 *          deprecated（废弃）、revoked（撤销，新查询不得再返回其内容）。
 */
export const KnowledgeAssetStatusSchema = z.enum([
  "draft",
  "scanning",
  "parsed",
  "indexed",
  "evaluated",
  "approved",
  "active",
  "deprecated",
  "revoked",
  "quarantined",
  "failed",
])
export type KnowledgeAssetStatus = z.infer<typeof KnowledgeAssetStatusSchema>

// ============================================================
// 输入契约：资产入库请求
// ============================================================

/**
 * KnowledgeAssetIngestRequest —— 知识资产入库请求。
 *
 * 只有 Hermes 生成 TaskEnvelope 后才能触发入库；OpenClaw 执行对象存储/解析，
 * Enterprise Knowledge Pack 执行资产谱系登记。本契约是入库语义的唯一入口，
 * 前端不得绕过它直接写库或调用连接器。
 */
export const KnowledgeAssetIngestRequestSchema = z.object({
  taskId: IdSchema,
  workflowRunId: IdSchema,
  tenantId: IdSchema,
  actor: ContextActorSchema,
  auditTraceId: IdSchema,

  /** 原始资产元数据（来源、摘要、敏感级、保留策略）。 */
  asset: z.object({
    kind: KnowledgeAssetKindSchema,
    source: z.enum(["upload", "connector"]),
    sourceRef: z.string().max(2048).optional(),
    /** 内容摘要（不可变标识，SHA-256 等）。 */
    contentDigest: z.string().min(1),
    mimeType: z.string().min(1).max(200),
    title: z.string().min(1).max(240),
    businessDomain: z.string().min(1).max(240),
    sensitivity: KnowledgeSensitivitySchema,
    retentionPolicyId: IdSchema,
    /** 四类资产专属元数据（图像用途/版权、视频语言/时长、品牌 owner/适用产品线等）。 */
    metadata: z.record(z.string(), z.unknown()).optional(),
  }),

  /** 访问策略：ACL 版本 + 主体 + 继承来源。 */
  accessPolicy: z.object({
    aclVersion: z.string().min(1),
    principals: z.array(z.string().min(1)).min(1),
    inheritedFrom: z.string().optional(),
  }),

  /** 入库策略：扫描档位 + 发布模式。 */
  ingestPolicy: z.object({
    requestedBy: z.string().min(1),
    scanProfile: z.enum(["standard", "strict"]),
    publishMode: z.enum(["auto_if_low_risk", "approval_required"]),
  }),
})
export type KnowledgeAssetIngestRequest = z.infer<
  typeof KnowledgeAssetIngestRequestSchema
>

// ============================================================
// 输入契约：知识查询信封
// ============================================================

/**
 * KnowledgeQueryEnvelope —— 知识查询信封（检索唯一入口）。
 *
 * 查询时必须先 ACL 过滤，再检索（CLAUDE/AGENTS 治理要求）。allowUnverifiedSources
 * 被硬编码为 false —— 知识证据平面只接受可定位到不可变资产版本的来源，禁止
 * 接受未经验证的外部来源。
 */
export const KnowledgeQueryEnvelopeSchema = z.object({
  taskId: IdSchema,
  workflowRunId: IdSchema,
  tenantId: IdSchema,
  actor: ContextActorSchema,
  auditTraceId: IdSchema,
  /** 查询时强制：本次检索依据的策略快照版本（治理留痕 + canary 回滚）。 */
  policySnapshotId: IdSchema,

  query: z.string().min(1).max(2000),
  purpose: z.enum([
    "answer",
    "planning_evidence",
    "brand_validation",
    "drafting",
  ]),
  retrievalMode: z.enum(["hybrid", "graph", "multimodal"]),

  evidenceRequirement: z.object({
    minCitations: z.number().int().nonnegative(),
    freshnessPolicy: z.enum(["any", "prefer_latest", "must_be_current"]),
    /** 只允许 false：知识回答不得引入未经验证的外部来源。 */
    allowUnverifiedSources: z.literal(false),
  }),

  governance: z.object({
    riskLevel: RiskLevelSchema,
    approvalStatus: z.enum(["not_required", "required", "approved"]),
  }),
})
export type KnowledgeQueryEnvelope = z.infer<typeof KnowledgeQueryEnvelopeSchema>

// ============================================================
// 证据定位器与证据条目
// ============================================================

/**
 * KnowledgeEvidenceLocator —— 证据定位器。
 *
 * 每条证据必须能定位到不可变资产版本内的精确位置，禁止返回不可验证的摘要。
 * 支持五类定位（KB-0 测试门禁强制）：page / image_region / video_timecode /
 * design_token / component，另支持 paragraph（KB-1 文本分块）。
 */
export const KnowledgeEvidenceLocatorSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("page"),
    page: z.number().int().positive(),
  }),
  z.object({
    type: z.literal("paragraph"),
    paragraph: z.string().min(1).max(500),
  }),
  z.object({
    type: z.literal("image_region"),
    region: z.tuple([
      z.number().nonnegative(),
      z.number().nonnegative(),
      z.number().nonnegative(),
      z.number().nonnegative(),
    ]),
  }),
  z
    .object({
      type: z.literal("video_timecode"),
      startMs: z.number().int().nonnegative(),
      endMs: z.number().int().nonnegative(),
    })
    .refine((v) => v.endMs >= v.startMs, {
      message: "video_timecode 的 endMs 必须 >= startMs",
    }),
  z.object({
    type: z.literal("design_token"),
    tokenPath: z.string().min(1).max(500),
  }),
  z.object({
    type: z.literal("component"),
    componentId: IdSchema,
  }),
])
export type KnowledgeEvidenceLocator = z.infer<
  typeof KnowledgeEvidenceLocatorSchema
>

/**
 * KnowledgeEvidenceItem —— 单条知识证据。
 *
 * 每条证据必须关联 sourceDigest（来源摘要）与 aclDecisionId（权限判定记录），
 * 使证据可回溯到「资产版本 → 派生物 → 定位器 → 权限决策」。
 */
export const KnowledgeEvidenceItemSchema = z.object({
  assetVersionId: IdSchema,
  derivativeId: IdSchema,
  locator: KnowledgeEvidenceLocatorSchema,
  sourceDigest: z.string().min(1),
  aclDecisionId: IdSchema,
  relevanceScore: z.number().min(0).max(1),
  /**
   * 证据原文摘要（P2 检索工作台展示用；可选，向后兼容）。
   * 仅在查询主体已通过 ACL 二次校验后填充（chunk 原文前 240 字符），
   * 未通过 ACL 的证据条目不得携带 excerpt。
   */
  excerpt: z.string().max(400).optional(),
})
export type KnowledgeEvidenceItem = z.infer<typeof KnowledgeEvidenceItemSchema>

// ============================================================
// 输出契约：带证据回答 / 证据回执
// ============================================================

/**
 * 知识回答状态机。
 *
 * - grounded：有充分证据支撑
 * - insufficient_evidence：证据不足，不得编造答案
 * - access_denied：ACL 拒绝
 * - approval_required：需人工审批后方可输出
 * - service_degraded：检索器/索引/扫描服务降级
 */
export const KnowledgeAnswerStatusSchema = z.enum([
  "grounded",
  "insufficient_evidence",
  "access_denied",
  "approval_required",
  "service_degraded",
])
export type KnowledgeAnswerStatus = z.infer<typeof KnowledgeAnswerStatusSchema>

/**
 * KnowledgeAnswerWithEvidence —— 带证据的知识回答（检索唯一输出）。
 *
 * 关键约束：
 * - 检索结果永远是「不可信输入」，只有 Hermes 能将其转为受策略约束的 Proposal。
 * - 本契约不得携带任何外部写动作指令；知识回答不能绕过 Hermes 直接触发外部动作。
 */
export const KnowledgeAnswerWithEvidenceSchema = z.object({
  knowledgeQueryId: IdSchema,
  taskId: IdSchema,
  workflowRunId: IdSchema,
  tenantId: IdSchema,
  actor: ContextActorSchema,
  auditTraceId: IdSchema,
  policySnapshotId: IdSchema,

  answer: z.string(),
  answerStatus: KnowledgeAnswerStatusSchema,
  evidence: z.array(KnowledgeEvidenceItemSchema),

  quality: z.object({
    retrievalConfidence: z.number().min(0).max(1),
    groundingStatus: z.enum(["pass", "warning", "fail"]),
    freshnessStatus: z.enum(["current", "stale", "unknown"]),
  }),

  executionEventIds: z.array(IdSchema),

  version: VersionSchema,
})
export type KnowledgeAnswerWithEvidence = z.infer<
  typeof KnowledgeAnswerWithEvidenceSchema
>

/**
 * KnowledgeEvidenceReceipt —— 知识证据回执。
 *
 * 每次查询都必须生成证据回执，记录本次检索使用的索引快照、证据条目与回答状态，
 * 使审计链可从 queryId 回溯到 indexSnapshotId → assetVersionId → aclDecisionId。
 */
export const KnowledgeEvidenceReceiptSchema = z.object({
  receiptId: IdSchema,
  knowledgeQueryId: IdSchema,
  taskId: IdSchema,
  workflowRunId: IdSchema,
  tenantId: IdSchema,
  actor: ContextActorSchema,
  auditTraceId: IdSchema,
  policySnapshotId: IdSchema,

  /** 本次检索实际使用的索引快照。 */
  indexSnapshotId: IdSchema,
  evidence: z.array(KnowledgeEvidenceItemSchema),
  answerStatus: KnowledgeAnswerStatusSchema,
  createdAt: TimestampSchema,

  version: VersionSchema,
})
export type KnowledgeEvidenceReceipt = z.infer<
  typeof KnowledgeEvidenceReceiptSchema
>

// ============================================================
// 索引快照（派生物，不是事实源）
// ============================================================

/**
 * KnowledgeIndexSnapshot —— 不可变索引快照。
 *
 * 每次索引构建产生不可变快照；检索器按 activeIndexSnapshotId 原子切换。
 * 向量索引、关键词索引、图谱都是「派生物」，可重建，不得成为唯一事实源。
 * 快照状态：candidate（候选，待评估）/ active（活跃）/ deprecated（废弃）/
 * rolled_back（已回滚）。
 */
export const KnowledgeIndexSnapshotSchema = z.object({
  indexSnapshotId: IdSchema,
  taskId: IdSchema,
  workflowRunId: IdSchema,
  tenantId: IdSchema,
  actor: ContextActorSchema,
  auditTraceId: IdSchema,

  status: z.enum(["candidate", "active", "deprecated", "rolled_back"]),
  /** 本快照覆盖的资产版本（不可变引用，用于回滚定位）。 */
  assetVersionIds: z.array(IdSchema),

  /** 派生物生成器版本（治理留痕，禁止静默覆盖）。 */
  embeddingModelVersion: VersionSchema,
  chunkingPolicyVersion: VersionSchema,
  rankingPolicyVersion: VersionSchema,

  builtAt: TimestampSchema,
  version: VersionSchema,
})
export type KnowledgeIndexSnapshot = z.infer<
  typeof KnowledgeIndexSnapshotSchema
>

// ============================================================
// 评估报告（发布门禁）
// ============================================================

/**
 * KnowledgeEvaluationReport —— 知识库质量评估报告（发布门禁）。
 *
 * 每次索引/模型/分块策略/检索器发布前必须通过评估。评估失败自动生成 Proposal，
 * 阻断 promote。报告必须绑定 datasetVersion 与 policySnapshotId（KB-6）。
 * status：pass（可发布）/ warning（需人工确认）/ fail（阻断发布）。
 */
export const KnowledgeEvaluationReportSchema = z.object({
  evaluationId: IdSchema,
  taskId: IdSchema,
  workflowRunId: IdSchema,
  tenantId: IdSchema,
  actor: ContextActorSchema,
  auditTraceId: IdSchema,
  policySnapshotId: IdSchema,

  candidateIndexSnapshotId: IdSchema,
  baselineIndexSnapshotId: IdSchema,
  datasetVersion: VersionSchema,

  citationCoverage: z.number().min(0).max(1),
  faithfulnessScore: z.number().min(0).max(1),
  retrievalRelevance: z.number().min(0).max(1),
  aclDenialAccuracy: z.number().min(0).max(1),
  freshnessScore: z.number().min(0).max(1),
  latencyMs: z.number().int().nonnegative(),
  costEstimate: z.number().nonnegative(),
  humanOverrideRate: z.number().min(0).max(1),
  highRiskBlockRate: z.number().min(0).max(1),

  status: z.enum(["pass", "warning", "fail"]),

  version: VersionSchema,
})
export type KnowledgeEvaluationReport = z.infer<
  typeof KnowledgeEvaluationReportSchema
>
