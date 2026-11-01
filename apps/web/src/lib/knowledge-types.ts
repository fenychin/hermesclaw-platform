/**
 * 知识证据中心前端类型（KB-2）
 *
 * 与后端 store.serializeAsset / serializeQuery / serializeReceipt 对齐。
 * 所有字段来自后端真实字段，禁止硬编码「AI 已学习 N 份文件」类营销文案。
 */

export interface KnowledgeAssetView {
  assetId: string
  title: string
  kind: string
  sensitivity: "public" | "internal" | "confidential" | "restricted"
  status: string
  owner: string
  aclVersion: string
  indexSnapshotId: string | null
  auditTraceId: string
  businessDomain: string
  isOfficial?: boolean
  approvalStatus?: string
  metadata?: Record<string, unknown>
  createdAt: string
}

export interface KnowledgeEvidenceView {
  evidenceId: string
  assetVersionId: string
  derivativeId: string
  locator:
    | { type: "page"; page: number }
    | { type: "paragraph"; paragraph: string }
    | { type: "image_region"; region: [number, number, number, number] }
    | { type: "video_timecode"; startMs: number; endMs: number }
    | { type: "design_token"; tokenPath: string }
    | { type: "component"; componentId: string }
  sourceDigest: string
  aclDecisionId: string
  relevanceScore: number
  /** 证据原文摘要（P2 检索工作台实时结果携带；历史列表不携带）。 */
  excerpt?: string
}

export type KnowledgeAnswerStatus =
  | "grounded"
  | "insufficient_evidence"
  | "access_denied"
  | "approval_required"
  | "service_degraded"

/** 检索工作台实时查询结果（POST /api/knowledge/query → KnowledgeAnswerWithEvidence）。 */
export interface KnowledgeAnswerView {
  knowledgeQueryId: string
  taskId: string
  workflowRunId: string
  tenantId: string
  actor: { type: string; id: string; roles: string[] }
  auditTraceId: string
  policySnapshotId: string
  answer: string
  answerStatus: KnowledgeAnswerStatus
  evidence: KnowledgeEvidenceView[]
  quality: {
    retrievalConfidence: number
    groundingStatus: "pass" | "warning" | "fail"
    freshnessStatus: "current" | "stale" | "unknown"
  }
  executionEventIds: string[]
  version: string
}

export interface KnowledgeQueryView {
  queryId: string
  query: string
  answerStatus: KnowledgeAnswerStatus
  retrievalMode: string
  riskLevel: string
  policySnapshotId: string
  indexSnapshotId: string | null
  auditTraceId: string
  retrievalConfidence: number
  evidence: KnowledgeEvidenceView[]
  createdAt: string
}

export interface KnowledgeReceiptView {
  receiptId: string
  queryId: string
  taskId: string
  workflowRunId: string
  tenantId: string
  actorId: string
  auditTraceId: string
  policySnapshotId: string
  indexSnapshotId: string
  answerStatus: KnowledgeAnswerStatus
  automationLevel: string
  riskLevel: string
  approvalStatus: string
  eventStreamStatus: string
  receiptCompleteness: string
  evidenceCount: number
  createdAt: string
}

/** 品牌结构化派生物（KB-3 Brand System 视图）。 */
export interface BrandDerivativeView {
  derivativeId: string
  assetVersionId: string
  kind: "design_token" | "component" | "brand_rule"
  tokenPath: string | null
  tokenType: string | null
  tokenValue: string | null
  componentId: string | null
  componentName: string | null
  usageRule: string | null
  prohibitionRule: string | null
  accessibilityNote: string | null
  sourceParagraph: number
  sourceDigest: string
  version: string | null
}

/** 品牌资产（含派生）。 */
export interface BrandAssetView {
  assetId: string
  title: string
  kind: string
  sensitivity: string
  status: string
  owner: string
  aclVersion: string
  indexSnapshotId: string | null
  auditTraceId: string
  businessDomain: string
  isOfficial: boolean
  approvalStatus: string
  createdAt: string
  derivatives: BrandDerivativeView[]
}

/** 评估报告视图（KB-6 Evaluation & Releases）。 */
export interface EvaluationReportView {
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

/** 索引快照视图（KB-5/KB-6）。 */
export interface IndexSnapshotView {
  indexSnapshotId: string
  tenantId: string
  status: "candidate" | "active" | "deprecated" | "rolled_back"
  assetVersionIds: string[]
  embeddingModelVersion: string
  chunkingPolicyVersion: string
  rankingPolicyVersion: string
  evaluationReportId: string | null
  approvalId: string | null
  builtAt: string
}

/** 统计看板视图（P3 图表化，GET /api/knowledge/stats）。 */
export interface KnowledgeStatsView {
  totals: { assets: number; queries: number; active: number; indexedCoverage: number }
  byKind: Array<{ name: string; value: number }>
  byStatus: Array<{ name: string; value: number }>
  bySensitivity: Array<{ name: string; value: number }>
  byDomain: Array<{ name: string; value: number }>
  ingestTrend: Array<{ date: string; count: number }>
  queryTrend: Array<{ date: string; count: number }>
  vector: { available: boolean; modelVersion: string }
}

/** 知识图谱节点（P3 视觉化）。 */
export interface KnowledgeGraphNode {
  id: string
  label: string
  type: "asset" | "domain"
  kind?: string
  domain?: string
  status?: string
  weight: number
}

/** 知识图谱边。 */
export interface KnowledgeGraphEdge {
  source: string
  target: string
  type: "domain" | "citation"
}

/** 知识域视图（P4 知识本体 taxonomy）。 */
export interface KnowledgeDomainView {
  domainId: string
  key: string
  label: string
  labelEn: string | null
  labelHk: string | null
  description: string | null
  parentKey: string | null
  keywords: string[]
  sortOrder: number
  status: string
}
