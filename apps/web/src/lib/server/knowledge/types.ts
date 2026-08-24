/**
 * Knowledge Evidence Plane 存储层内部类型（KB-1）
 *
 * 只定义 KnowledgeAssetStore 内存实现使用的实体类型，不直接映射 Prisma。
 * 三域归属：Industry Pack Layer（Enterprise Knowledge Pack）。
 *
 * 这些实体在 ADR-037 中作为四层模型定义：
 * - KnowledgeAsset / KnowledgeAssetVersion → 原始资产层
 * - KnowledgeDerivative → 派生知识层（chunk 是文本派生物）
 * - KnowledgeIndexSnapshot → 可检索索引层
 * - KnowledgeQuery / KnowledgeEvidence / KnowledgeAclDecision → 证据与治理层
 *
 * 注意：本文件只服务 KB-1 内存实现，不引入 Prisma model（KB-5 之前无需持久化）。
 */
import type {
  KnowledgeAssetKind,
  KnowledgeSensitivity,
  KnowledgeAssetStatus,
  KnowledgeEvidenceLocator,
  KnowledgeAnswerStatus,
} from "@orrix/agent-os/event-contracts"

/** 资产库实体。 */
export interface KnowledgeAsset {
  assetId: string
  tenantId: string
  kind: KnowledgeAssetKind
  title: string
  businessDomain: string
  sensitivity: KnowledgeSensitivity
  retentionPolicyId: string
  status: KnowledgeAssetStatus
  /** 当前生效的资产版本 ID（状态流转后指向最新 active/已批准版本）。 */
  activeVersionId: string | null
  /** 资产 Owner（来自 ingest 的 actor）。 */
  owner: string
  /** 当前版本绑定的 ACL 版本（来自 accessPolicy.aclVersion）。 */
  aclVersion: string
  /** 最新构建的索引快照 ID（index 后回写）。 */
  indexSnapshotId: string | null
  /** 入库时的审计 Trace ID。 */
  auditTraceId: string
  /** 品牌系统是否已发布为 official 版本（KB-3：需 approval_required）。 */
  isOfficial: boolean
  /** 品牌系统审批状态（KB-3：official 发布需 approved）。 */
  approvalStatus: "not_required" | "pending" | "approved" | "rejected"
  /** 四类资产专属元数据（图像用途/版权、视频语言/时长、品牌 owner/适用产品线等）。 */
  metadata: Record<string, unknown>
  createdAt: string
}

/** 不可变资产版本。 */
export interface KnowledgeAssetVersion {
  assetVersionId: string
  assetId: string
  tenantId: string
  contentDigest: string
  mimeType: string
  source: "upload" | "connector"
  sourceRef?: string
  /** 原始文本内容（KB-1 仅文本资产；内存实现直接持有）。 */
  content: string
  /** ACL 快照：本版本绑定的权限主体与敏感级。 */
  aclVersion: string
  principals: string[]
  sensitivity: KnowledgeSensitivity
  scanProfile: "standard" | "strict"
  /** 扫描风险标记（简化扫描：注入/链接/敏感词命中）。 */
  riskFlags: string[]
  status: KnowledgeAssetStatus
  createdAt: string
}

/** 派生物：文本分块（绑定 ACL 与源版本）。 */
export interface KnowledgeDerivative {
  derivativeId: string
  assetVersionId: string
  tenantId: string
  kind:
    | "chunk"
    | "design_token"
    | "component"
    | "brand_rule"
    | "image_ocr"
    | "image_region"
    | "visual_description"
    | "video_transcript"
    | "video_timecode_segment"
    | "video_keyframe"
  /** 段落/分块编号（1-based），作为 locator 的 paragraph 或 page。 */
  index: number
  text: string
  /** 每个 chunk 绑定 ACL（查询时先过滤再检索）。 */
  aclVersion: string
  principals: string[]
  sensitivity: KnowledgeSensitivity
  sourceDigest: string
  /** 证据定位器（KB-3：品牌派生物用 design_token/component，文本用 paragraph；KB-4：多模态用 image_region/video_timecode）。 */
  locator: KnowledgeEvidenceLocator
}

/**
 * 品牌设计系统结构化派生物（KB-3）。
 *
 * Design Token、组件、品牌规则是独立结构化知识域，不是普通图片集合。
 * 每条派生必须绑定 assetVersionId 与 sourceDigest，且能回溯到 tokenPath 或 componentId。
 */
export interface BrandDesignSystemDerivative {
  derivativeId: string
  assetVersionId: string
  tenantId: string
  kind: "design_token" | "component" | "brand_rule"
  /** Design Token 稳定路径（如 color.brand.primary）。 */
  tokenPath: string | null
  tokenType: string | null
  tokenValue: string | null
  componentId: string | null
  componentName: string | null
  /** 品牌规则：使用规则 / 禁用规则 / 可访问性说明。 */
  usageRule: string | null
  prohibitionRule: string | null
  accessibilityNote: string | null
  /** 规则定位到原文段落（paragraph 编号，1-based）。 */
  sourceParagraph: number
  sourceDigest: string
  /** 品牌系统版本（官方发布时标记，Draft 无）。 */
  version: string | null
}

/**
 * 多模态结构化派生物（KB-4）。
 *
 * 图像与视频资产的可审计派生物，每条必须绑定区域/时间码定位器与生成器版本。
 * OCR 文本、字幕、视觉描述均视为不可信内容，命中注入标记时进入隔离。
 */
export interface MultimodalDerivative {
  derivativeId: string
  assetVersionId: string
  tenantId: string
  kind:
    | "image_ocr"
    | "image_region"
    | "visual_description"
    | "video_transcript"
    | "video_timecode_segment"
    | "video_keyframe"
  /** 图像 ID（图像资产）。 */
  imageId: string | null
  width: number | null
  height: number | null
  /** 图像区域 [x, y, w, h]（image_ocr / image_region）。 */
  region: [number, number, number, number] | null
  /** OCR/视觉描述/字幕的文本内容。 */
  text: string
  /** 视频时长（视频资产）。 */
  durationMs: number | null
  /** 时间码段（video_transcript / video_timecode_segment）。 */
  startMs: number | null
  endMs: number | null
  /** 关键帧时间戳（video_keyframe）。 */
  timestampMs: number | null
  /** 生成器版本（视觉描述 / OCR / ASR 模型版本）。 */
  generatorVersion: string
  /** 风险标记（注入检测命中）。 */
  riskFlags: string[]
  sourceDigest: string
}

/** 索引快照（不可变，绑定生成器版本）。 */
export interface KnowledgeIndexSnapshot {
  indexSnapshotId: string
  tenantId: string
  status: "candidate" | "active" | "deprecated" | "rolled_back"
  assetVersionIds: string[]
  /** 简化倒排索引：token → derivativeId 集合。 */
  inverted: Map<string, Set<string>>
  embeddingModelVersion: string
  chunkingPolicyVersion: string
  rankingPolicyVersion: string
  builtAt: string
  /** 评估报告 ID（promote 前必须绑定，KB-5）。 */
  evaluationReportId: string | null
  /** 审批 ID（promote 前必须绑定，KB-5）。 */
  approvalId: string | null
}

/** 查询时 ACL 判定记录。 */
export interface KnowledgeAclDecision {
  aclDecisionId: string
  queryId: string
  tenantId: string
  principal: string
  allowedDerivativeIds: string[]
  deniedCount: number
  decidedAt: string
}

/** 知识查询记录。 */
export interface KnowledgeQuery {
  queryId: string
  tenantId: string
  actorId: string
  query: string
  retrievalMode: "hybrid" | "graph" | "multimodal"
  riskLevel: string
  policySnapshotId: string
  indexSnapshotId: string | null
  answerStatus: KnowledgeAnswerStatus
  /** 查询时的审计 Trace ID。 */
  auditTraceId: string
  /** 本次查询的检索置信度（0-1，grounded 时有值）。 */
  retrievalConfidence: number
  createdAt: string
}

/** 单条证据（输出侧，已含定位器与来源摘要）。 */
export interface KnowledgeEvidence {
  evidenceId: string
  queryId: string
  assetVersionId: string
  derivativeId: string
  locator: KnowledgeEvidenceLocator
  sourceDigest: string
  aclDecisionId: string
  relevanceScore: number
}

/** 证据回执。 */
export interface KnowledgeEvidenceReceipt {
  receiptId: string
  queryId: string
  taskId: string
  workflowRunId: string
  tenantId: string
  actorId: string
  auditTraceId: string
  policySnapshotId: string
  indexSnapshotId: string
  evidence: KnowledgeEvidence[]
  answerStatus: KnowledgeAnswerStatus
  /** 自动化授权等级（KB-1 认知型查询固定 L1，仅建议级）。 */
  automationLevel: "L1" | "L2" | "L3" | "L4"
  /** 查询风险等级。 */
  riskLevel: "low" | "medium" | "high"
  /** 审批状态（KB-1 查询不触发审批，固定 not_required）。 */
  approvalStatus: "not_required" | "pending" | "approved" | "rejected"
  /** 事件流状态（KB-1 无外部执行，固定 not_started）。 */
  eventStreamStatus: "not_started" | "streaming" | "completed" | "failed"
  /** 回执完整性（KB-1 无外部动作，固定 not_applicable）。 */
  receiptCompleteness: "not_applicable" | "complete" | "partial" | "missing"
  createdAt: string
}

/** 审计事件（DI sink 的入参，由生产层桥接到 createAuditEntry）。 */
export interface KnowledgeAuditEvent {
  action: string
  actor: string
  targetType: string
  targetId: string
  detail: string
  riskLevel: "low" | "medium" | "high"
  taskId: string
  workflowRunId: string
  tenantId: string
  auditTraceId: string
  contextSnapshot?: Record<string, unknown>
}

/** 审计写入依赖（生产注入 createAuditEntry 桥接，测试注入记录数组）。 */
export interface KnowledgeAuditSink {
  write(event: KnowledgeAuditEvent): Promise<void> | void
}

/** 查询结果（含回答 + 证据 + 回执）。 */
export interface KnowledgeQueryResult {
  knowledgeQueryId: string
  taskId: string
  workflowRunId: string
  tenantId: string
  actorId: string
  auditTraceId: string
  policySnapshotId: string
  answer: string
  answerStatus: KnowledgeAnswerStatus
  evidence: KnowledgeEvidence[]
  retrievalConfidence: number
  groundingStatus: "pass" | "warning" | "fail"
  freshnessStatus: "current" | "stale" | "unknown"
  executionEventIds: string[]
  receipt: KnowledgeEvidenceReceipt
}

/** 确定性 embedding（本地 stub，保留模型版本）。 */
export type EmbeddingVector = number[]

/** 关键词 token 化结果。 */
export interface TokenizedChunk {
  derivativeId: string
  tokens: string[]
}

/**
 * 知识连接器绑定（KB-5）。
 *
 * 外部知识源同步的配置对象，同步由 Hermes 创建 TaskEnvelope 触发，
 * OpenClaw 执行连接器拉取并回传 ExecutionEvent / ActionReceipt。
 */
export interface KnowledgeConnectorBinding {
  connectorId: string
  sourceType: string
  sourceRef: string
  tenantId: string
  aclPolicyRef: string
  syncMode: "manual" | "scheduled" | "event"
  /** scheduled 模式的触发间隔（毫秒）。 */
  scheduleIntervalMs?: number
  createdAt: string
}

/**
 * OpenClaw 执行发射器（DI，KB-5）。
 *
 * store 生成符合 ExecutionEvent / ActionReceipt 契约的对象后，经此接口交给生产层
 * 桥接到 ingestExecutionEvent / ingestActionReceipt。测试注入记录数组，零 Prisma 依赖。
 */
export interface KnowledgeOpenClawEmitter {
  emitEvent(event: {
    eventId: string
    taskId: string
    workflowRunId: string
    runtimeId: string
    eventType: string
    status: string
    timestamp: string
    payload: Record<string, unknown>
    connectorId?: string
    version: string
  }): Promise<void> | void
  emitReceipt(receipt: {
    receiptId: string
    taskId: string
    workflowRunId: string
    connectorId: string
    idempotencyKey: string
    outcome: "success" | "failure"
    executedAt: string
    response: Record<string, unknown>
    failureReason?: string
    version: string
  }): Promise<void> | void
}

/** 同步结果（KB-5）。 */
export interface KnowledgeSyncResult {
  connectorId: string
  taskId: string
  workflowRunId: string
  assetVersionIds: string[]
  eventIds: string[]
  receiptIds: string[]
  failureReason: string | null
  /** 同步触发来源（manual / scheduled / event）。 */
  triggerSource: "manual" | "scheduled" | "event"
}

/**
 * 金标数据集（KB-6）。
 *
 * 评估门禁的回归基准：每道题期望返回的资产版本 + 风险标签。
 */
export interface KnowledgeGoldenDataset {
  datasetId: string
  version: string
  questions: Array<{
    question: string
    expectedEvidenceAssetVersionIds: string[]
    riskTags: string[]
  }>
}

/**
 * 知识评估报告（KB-6）。
 *
 * 评估通过（pass）才能申请 promote；warning/fail 阻断发布并生成 Proposal。
 */
export interface KnowledgeEvaluationReport {
  evaluationId: string
  candidateIndexSnapshotId: string
  baselineIndexSnapshotId: string
  datasetId: string
  datasetVersion: string
  policySnapshotId: string
  citationCoverage: number
  faithfulnessScore: number
  retrievalRelevance: number
  aclDenialAccuracy: number
  freshnessScore: number
  latencyMs: number
  costEstimate: number
  humanOverrideRate: number
  highRiskBlockRate: number
  status: "pass" | "warning" | "fail"
  createdAt: string
}

/** Shadow Query 对比结果（KB-6）。 */
export interface ShadowQueryResult {
  query: string
  active: {
    answerStatus: string
    evidenceCount: number
    latencyMs: number
    cost: number
  }
  candidate: {
    answerStatus: string
    evidenceCount: number
    latencyMs: number
    cost: number
  }
  /** 生产回答仍来自 active，candidate 仅对比。 */
  productionUsed: "active"
}

/**
 * 领域图谱快照（KB-7）。
 *
 * 为已验证的高价值行业包引入领域图谱增强检索。图谱构建只从 Approved/Active
 * 资产抽取；图谱快照 promote 必须评估 pass；支持 rollback。
 */
export interface KnowledgeGraphSnapshot {
  graphSnapshotId: string
  industryPackId: string
  sourceIndexSnapshotId: string
  entityExtractionVersion: string
  relationExtractionVersion: string
  communitySummaryVersion: string
  status: "candidate" | "active" | "deprecated" | "rolled_back"
  entities: GraphEntity[]
  relationships: GraphRelationship[]
  claims: GraphClaim[]
  evaluationReportId: string | null
  builtAt: string
}

/** 图谱实体（KB-7）。 */
export interface GraphEntity {
  entityId: string
  name: string
  type: string
  /** 时间有效性。 */
  validFrom: string | null
  validTo: string | null
  /** 每个实体必须绑定证据（sourceEvidenceIds），未绑定不得进入检索。 */
  sourceEvidenceIds: string[]
}

/** 图谱关系（KB-7）。 */
export interface GraphRelationship {
  relationshipId: string
  fromEntityId: string
  toEntityId: string
  type: string
  validFrom: string | null
  validTo: string | null
  sourceEvidenceIds: string[]
}

/** 图谱声明（KB-7）。 */
export interface GraphClaim {
  claimId: string
  subject: string
  predicate: string
  object: string
  validFrom: string | null
  validTo: string | null
  sourceEvidenceIds: string[]
}

/** Graph 检索结果（证据链，非图谱摘要）。 */
export interface GraphRetrievalResult {
  query: string
  /** 命中的实体/关系/声明，每条都绑定证据。 */
  entities: GraphEntity[]
  relationships: GraphRelationship[]
  claims: GraphClaim[]
  /** 证据链：回溯到原始资产版本。 */
  evidenceAssetVersionIds: string[]
}

/**
 * Agentic RAG 计划约束（KB-7）。
 *
 * 多步骤检索必须受 HarnessPlan 控制：最大步数、最大 token、允许知识域、审批策略。
 */
export interface AgenticRagPlan {
  maxSteps: number
  maxTokens: number
  allowedKnowledgeDomains: string[]
  approvalPolicy: "auto_if_low_risk" | "approval_required"
}
