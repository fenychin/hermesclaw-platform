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
} from "@hermesclaw/event-contracts"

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
  kind: "chunk" | "design_token" | "component" | "brand_rule"
  /** 段落/分块编号（1-based），作为 locator 的 paragraph 或 page。 */
  index: number
  text: string
  /** 每个 chunk 绑定 ACL（查询时先过滤再检索）。 */
  aclVersion: string
  principals: string[]
  sensitivity: KnowledgeSensitivity
  sourceDigest: string
  /** 证据定位器（KB-3：品牌派生物用 design_token/component，文本用 paragraph）。 */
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
