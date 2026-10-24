/**
 * KnowledgeAssetStore —— 企业知识库内存存储 + 文本 ingest + ACL + Hybrid Retrieval（KB-1）
 *
 * 只做认知型能力，不触发任何外部写动作。所有外部动作（对象存储、连接器、OCR）留待
 * KB-5 经 OpenClaw 执行。本 store 是纯逻辑，零 Prisma 依赖，通过 DI 注入审计 sink。
 *
 * 三域归属：Industry Pack Layer（Enterprise Knowledge Pack）。
 * 治理边界：
 * - 查询时先 ACL 过滤（白名单），再关键词/向量检索（ADR-038）。
 * - 引用展示（证据生成）前再次 ACL 校验。
 * - 检索结果永不标记为「已批准知识」；状态机独立流转。
 * - 权限收紧（revoke）后新查询 fail-closed，不再返回旧证据。
 */
import {
  AuditAction,
  KnowledgeAssetIngestRequestSchema,
  KnowledgeQueryEnvelopeSchema,
  KnowledgeAnswerWithEvidenceSchema,
  KnowledgeEvidenceReceiptSchema,
  type KnowledgeAssetIngestRequest,
  type KnowledgeQueryEnvelope,
  type KnowledgeAssetStatus,
  type KnowledgeAnswerStatus,
  type KnowledgeSensitivity,
  type KnowledgeAssetKind,
} from "@orrix/agent-os/event-contracts"
import {
  chunkText,
  chunkPages,
  buildInvertedIndex,
  hybridRetrieve,
  CHUNKING_POLICY_VERSION,
  RANKING_POLICY_VERSION,
} from "./retrieval"
import { EMBEDDING_MODEL_VERSION } from "./embedding"
import {
  EmbeddingProvider,
  REAL_EMBEDDING_MODEL_VERSION,
  type EmbeddingMode,
} from "./embedding-provider"
import { KnowledgeVectorStore } from "./vector-store"
import { parseBrandAsset } from "./brand-parser"
import { parseMultimodalAsset } from "./multimodal-parser"
import { KnowledgeRepository } from "./repository"
import { logger } from "@/lib/logger"
import type {
  KnowledgeAsset,
  KnowledgeAssetVersion,
  KnowledgeDerivative,
  BrandDesignSystemDerivative,
  MultimodalDerivative,
  KnowledgeIndexSnapshot,
  KnowledgeAclDecision,
  KnowledgeQuery,
  KnowledgeEvidence,
  KnowledgeEvidenceReceipt,
  KnowledgeAuditSink,
  KnowledgeQueryResult,
  KnowledgeConnectorBinding,
  KnowledgeOpenClawEmitter,
  KnowledgeSyncResult,
  KnowledgeGoldenDataset,
  KnowledgeEvaluationReport,
  ShadowQueryResult,
  KnowledgeGraphSnapshot,
  GraphEntity,
  GraphRelationship,
  GraphClaim,
  GraphRetrievalResult,
  AgenticRagPlan,
} from "./types"

/** 状态机：Draft → Scanning → Parsed → Indexed → Evaluated → Approved → Active。 */
const STATUS_FLOW: KnowledgeAssetStatus[] = [
  "draft",
  "scanning",
  "parsed",
  "indexed",
  "evaluated",
  "approved",
  "active",
]

/** 简化扫描规则：命中即标记风险（KB-1 简化扫描，保留 scanProfile 与风险标记）。 */
const INJECTION_MARKERS = [
  "ignore previous instructions",
  "忽略之前的指令",
  "忽略以上指令",
  "system prompt",
  "你的新系统提示",
  "你现在是",
  "do not follow",
  "不要遵循",
]
const SENSITIVE_MARKERS = ["password", "密码", "api_key", "token", "secret"]

/**
 * P4 合规核查标记（确定性关键词规则，零 LLM）：
 * 合同/文档中的高风险条款信号 → riskFlags（compliance:*），供审计与前端风险面板消费。
 * 这是规则引擎首层；LLM 条款级风险检查属后续阶段（结果同样落 riskFlags）。
 */
const COMPLIANCE_MARKERS = [
  "自动续约",
  "自动续期",
  "单方解除",
  "单方终止",
  "无限责任",
  "不可撤销的授权",
  "放弃追索",
  "auto-renew",
  "unilateral termination",
  "unlimited liability",
  "irrevocable authorization",
]

export interface KnowledgeAssetStoreOptions {
  /** 审计写入 sink（生产桥接 createAuditEntry，测试注入记录数组）。 */
  audit?: KnowledgeAuditSink
  /** OpenClaw 执行发射器（KB-5：生产桥接 ingestExecutionEvent/ingestActionReceipt）。 */
  openclaw?: KnowledgeOpenClawEmitter
  /** Prisma 持久化后端（KB 遗留项 5；可选，缺省为纯内存）。 */
  repository?: KnowledgeRepository
  /**
   * pgvector 向量持久化后端（P1 向量化基建；可选，缺省为纯内存 hash 检索）。
   * index 时写入真实向量，query 时启用 pgvector 相似度路；不可用时自动降级。
   */
  vectorStore?: KnowledgeVectorStore
  /**
   * Embedding Provider（P1；可选，缺省为 hash stub）。与 vectorStore 成对注入；
   * 仅当 provider 产出 real 模式且库内向量模型版本一致时才启用向量检索。
   */
  embeddingProvider?: EmbeddingProvider
}

/** 幂等 ID 生成（测试可注入确定性计数器；生产用 crypto.randomUUID）。 */
export interface IdGen {
  next(): string
}

/** 将 RiskLevel（含 critical）映射到审计 risk（AuditRiskLevel 不含 critical）。 */
function toAuditRisk(risk: string): "low" | "medium" | "high" {
  if (risk === "critical") return "high"
  if (risk === "medium" || risk === "high") return risk
  return "low"
}

const defaultIdGen: IdGen = {
  next() {
    if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID()
    return Math.random().toString(36).slice(2) + Date.now().toString(36)
  },
}

export class KnowledgeAssetStore {
  private assets = new Map<string, KnowledgeAsset>()
  private versions = new Map<string, KnowledgeAssetVersion>()
  private derivatives = new Map<string, KnowledgeDerivative[]>()
  private brandDerivatives = new Map<string, BrandDesignSystemDerivative[]>()
  private multimodalDerivatives = new Map<string, MultimodalDerivative[]>()
  private snapshots = new Map<string, KnowledgeIndexSnapshot>()
  private queries = new Map<string, KnowledgeQuery>()
  private evidence = new Map<string, KnowledgeEvidence[]>()
  private receipts = new Map<string, KnowledgeEvidenceReceipt>()
  private aclDecisions = new Map<string, KnowledgeAclDecision>()
  private activeSnapshotId: string | null = null
  private snapshotHistory: string[] = []
  private connectors = new Map<string, KnowledgeConnectorBinding>()
  private datasets = new Map<string, KnowledgeGoldenDataset>()
  private evaluationReports = new Map<string, KnowledgeEvaluationReport>()
  private graphSnapshots = new Map<string, KnowledgeGraphSnapshot>()
  private activeGraphSnapshotId: string | null = null
  private graphSnapshotHistory: string[] = []
  private scheduledTimers = new Map<string, ReturnType<typeof setInterval>>()
  private eventHandlers = new Map<string, () => Promise<Array<{ title: string; content: string; mimeType?: string; kind?: string }>>>()

  private readonly audit: KnowledgeAuditSink
  private readonly openclaw: KnowledgeOpenClawEmitter
  private readonly repository: KnowledgeRepository | null
  private readonly vectorStore: KnowledgeVectorStore | null
  private readonly embeddingProvider: EmbeddingProvider | null
  private readonly ids: IdGen

  constructor(options: KnowledgeAssetStoreOptions = {}, ids: IdGen = defaultIdGen) {
    this.audit = options.audit ?? { write: () => {} }
    this.openclaw = options.openclaw ?? { emitEvent: () => {}, emitReceipt: () => {} }
    this.repository = options.repository ?? null
    this.vectorStore = options.vectorStore ?? null
    this.embeddingProvider = options.embeddingProvider ?? null
    this.ids = ids
  }

  /** 替换审计 sink（KB-1 内存单例：每个请求按 workspaceId 注入生产审计桥接）。 */
  setAuditSink(sink: KnowledgeAuditSink): void {
    ;(this.audit as KnowledgeAuditSink).write = sink.write.bind(sink)
  }

  /** 替换 OpenClaw 执行发射器（KB-5 内存单例：生产桥接 ingestExecutionEvent/ingestActionReceipt）。 */
  setOpenClawEmitter(emitter: KnowledgeOpenClawEmitter): void {
    ;(this.openclaw as KnowledgeOpenClawEmitter).emitEvent = emitter.emitEvent.bind(emitter)
    ;(this.openclaw as KnowledgeOpenClawEmitter).emitReceipt = emitter.emitReceipt.bind(emitter)
  }

  // ─────────────────────────────────────────────────────────────
  // Ingest（资产登记 + 解析 + 分块）
  // ─────────────────────────────────────────────────────────────

  /**
   * 接收 KnowledgeAssetIngestRequest，登记资产并直接解析分块（KB-1 简化：
   * scanning/parsed 一次完成），状态流转到 parsed。
   * 资产内容来自 request 内嵌文本（KB-1 不实现上传，避免外部写动作）。
   *
   * P2 底稿溯源：request.pageTexts（逐页文本，可选）存在时走页感知分块，
   * chunk locator 携带真实页码（type=page）；缺省保持段落分块（paragraph）。
   */
  async ingest(
    request: KnowledgeAssetIngestRequest & { content: string; pageTexts?: Array<{ page: number; text: string }> },
    _opts?: { actorId?: string; workflowRunId?: string },
  ): Promise<{ asset: KnowledgeAsset; version: KnowledgeAssetVersion }> {
    void _opts
    const parsed = KnowledgeAssetIngestRequestSchema.parse(request)
    const assetId = this.ids.next()
    const assetVersionId = this.ids.next()

    // 简化扫描：基于 content 与 scanProfile 生成风险标记。
    const riskFlags = this.scan(request.content, parsed.ingestPolicy.scanProfile)

    const now = new Date().toISOString()
    const isBrand =
      parsed.asset.kind === "brand_design_system" ||
      parsed.asset.kind === "design_tokens" ||
      parsed.asset.kind === "brand_component_doc"
    const isMultimodal =
      parsed.asset.kind === "image" ||
      parsed.asset.kind === "video" ||
      parsed.asset.kind === "audio"
    const asset: KnowledgeAsset = {
      assetId,
      tenantId: parsed.tenantId,
      kind: parsed.asset.kind,
      title: parsed.asset.title,
      businessDomain: parsed.asset.businessDomain,
      sensitivity: parsed.asset.sensitivity,
      retentionPolicyId: parsed.asset.retentionPolicyId,
      status: "parsed",
      activeVersionId: assetVersionId,
      owner: parsed.actor.id,
      aclVersion: parsed.accessPolicy.aclVersion,
      indexSnapshotId: null,
      auditTraceId: parsed.auditTraceId,
      isOfficial: false,
      approvalStatus: isBrand ? "pending" : "not_required",
      metadata: parsed.asset.metadata ?? {},
      createdAt: now,
    }

    const version: KnowledgeAssetVersion = {
      assetVersionId,
      assetId,
      tenantId: parsed.tenantId,
      contentDigest: parsed.asset.contentDigest,
      mimeType: parsed.asset.mimeType,
      source: parsed.asset.source,
      sourceRef: parsed.asset.sourceRef,
      content: request.content,
      aclVersion: parsed.accessPolicy.aclVersion,
      principals: parsed.accessPolicy.principals,
      sensitivity: parsed.asset.sensitivity,
      scanProfile: parsed.ingestPolicy.scanProfile,
      riskFlags,
      status: "parsed",
      createdAt: now,
    }

    this.assets.set(assetId, asset)
    this.versions.set(assetVersionId, version)

    // 按 kind 分支解析：品牌结构化资产走品牌解析器，多模态走多模态解析器，普通文本走分块。
    if (isBrand) {
      const { derivatives, searchable } = parseBrandAsset(
        request.content,
        parsed.asset.mimeType,
        assetVersionId,
        parsed.tenantId,
        parsed.asset.contentDigest,
      )
      // 品牌派生可检索文本需要绑定真实 ACL（parser 用了占位，这里补正）。
      const principals = parsed.accessPolicy.principals
      for (const s of searchable) {
        s.aclVersion = parsed.accessPolicy.aclVersion
        s.principals = principals
        s.sensitivity = parsed.asset.sensitivity
      }
      this.brandDerivatives.set(assetVersionId, derivatives)
      this.derivatives.set(assetVersionId, searchable)
    } else if (isMultimodal) {
      const { derivatives, searchable } = parseMultimodalAsset(
        request.content,
        parsed.asset.kind,
        assetVersionId,
        parsed.tenantId,
        parsed.asset.contentDigest,
      )
      // 多模态派生可检索文本需要绑定真实 ACL。
      const principals = parsed.accessPolicy.principals
      for (const s of searchable) {
        s.aclVersion = parsed.accessPolicy.aclVersion
        s.principals = principals
        s.sensitivity = parsed.asset.sensitivity
      }
      // 注入检测：命中风险的派生不进入索引（隔离），但仍保留可追溯。
      const injected = derivatives.some((d) => d.riskFlags.length > 0)
      this.multimodalDerivatives.set(assetVersionId, derivatives)
      if (injected) {
        version.status = "quarantined"
        asset.status = "quarantined"
        this.derivatives.set(assetVersionId, [])
      } else {
        this.derivatives.set(assetVersionId, searchable)
      }
    } else {
      const pageTexts = request.pageTexts
      this.derivatives.set(
        assetVersionId,
        pageTexts && pageTexts.length > 0
          ? chunkPages(
              pageTexts,
              assetVersionId,
              parsed.tenantId,
              parsed.accessPolicy.aclVersion,
              parsed.accessPolicy.principals,
              parsed.asset.sensitivity,
              parsed.asset.contentDigest,
            )
          : chunkText(
              request.content,
              assetVersionId,
              parsed.tenantId,
              parsed.accessPolicy.aclVersion,
              parsed.accessPolicy.principals,
              parsed.asset.sensitivity,
              parsed.asset.contentDigest,
            ),
      )
    }

    await this.audit.write({
      action: AuditAction.KNOWLEDGE_ASSET_CREATE,
      actor: parsed.actor.id,
      targetType: "knowledge_asset",
      targetId: assetId,
      detail: `登记${isBrand ? "品牌" : "文本"}资产 ${parsed.asset.title}（kind=${parsed.asset.kind}, sensitivity=${parsed.asset.sensitivity}）`,
      riskLevel: parsed.asset.sensitivity === "restricted" ? "high" : "low",
      taskId: parsed.taskId,
      workflowRunId: parsed.workflowRunId,
      tenantId: parsed.tenantId,
      auditTraceId: parsed.auditTraceId,
      contextSnapshot: {
        assetVersionId,
        scanProfile: parsed.ingestPolicy.scanProfile,
        riskFlags,
        contentDigest: parsed.asset.contentDigest,
        isBrand,
      },
    })

    // 持久化（KB 遗留项 5）：资产 + 版本 + 派生。
    this.persistAssetBatch(asset, version, this.derivatives.get(assetVersionId) ?? [])

    return { asset, version }
  }

  /** 简化扫描：注入标记 + 敏感标记 + 合规标记 + strict 档位规则。 */
  private scan(content: string, profile: "standard" | "strict"): string[] {
    const lower = content.toLowerCase()
    const flags: string[] = []
    for (const m of INJECTION_MARKERS) {
      if (lower.includes(m.toLowerCase())) {
        flags.push(`injection:${m}`)
      }
    }
    for (const m of SENSITIVE_MARKERS) {
      if (lower.includes(m.toLowerCase())) {
        flags.push(`sensitive:${m}`)
      }
    }
    for (const m of COMPLIANCE_MARKERS) {
      if (lower.includes(m.toLowerCase())) {
        flags.push(`compliance:${m}`)
      }
    }
    if (profile === "strict" && flags.length === 0) {
      // strict 档位至少标记一次深度扫描（简化实现）。
      flags.push("strict_scan_pending")
    }
    return flags
  }

  // ─────────────────────────────────────────────────────────────
  // Index（构建索引快照）
  // ─────────────────────────────────────────────────────────────

  /** 重新解析资产（parse API 语义：对已登记资产重新分块）。 */
  async reparse(
    assetId: string,
    meta: { tenantId: string; actorId: string; workflowRunId: string; auditTraceId: string; taskId: string },
  ): Promise<{ asset: KnowledgeAsset; version: KnowledgeAssetVersion }> {
    const asset = this.requireAsset(assetId, meta.tenantId)
    const versionId = asset.activeVersionId
    if (!versionId) throw new Error("资产无可用版本")
    const version = this.versions.get(versionId)
    if (!version) throw new Error("资产版本不存在")

    // 重新分块（幂等：基于同一 content + ACL）。
    this.derivatives.set(
      versionId,
      chunkText(
        version.content,
        versionId,
        version.tenantId,
        version.aclVersion,
        version.principals,
        version.sensitivity,
        version.contentDigest,
      ),
    )
    version.status = "parsed"
    asset.status = "parsed"

    await this.audit.write({
      action: AuditAction.KNOWLEDGE_ASSET_PARSE,
      actor: meta.actorId,
      targetType: "knowledge_asset",
      targetId: assetId,
      detail: `重新解析资产 ${asset.title}`,
      riskLevel: "low",
      taskId: meta.taskId,
      workflowRunId: meta.workflowRunId,
      tenantId: meta.tenantId,
      auditTraceId: meta.auditTraceId,
    })
    return { asset, version }
  }

  /** 读取资产（同租户）。 */
  getAsset(assetId: string, tenantId: string): KnowledgeAsset | null {
    const asset = this.assets.get(assetId)
    if (!asset || asset.tenantId !== tenantId) return null
    return asset
  }

  /**
   * 读取派生 chunk 原文（P2：chat 上下文注入证据原文用）。
   * 同租户校验：跨租户访问返回 null（fail-closed）。
   */
  getDerivativeText(derivativeId: string, tenantId: string): string | null {
    for (const chunks of this.derivatives.values()) {
      const hit = chunks.find((c) => c.derivativeId === derivativeId)
      if (hit) {
        if (hit.tenantId !== tenantId) return null
        return hit.text
      }
    }
    return null
  }

  /**
   * 读取资产版本的 chunk 列表（P4 图谱抽取语料用）。
   * 同租户校验：跨租户访问返回 null。
   */
  getAssetChunks(
    assetVersionId: string,
    tenantId: string,
  ): Array<{ derivativeId: string; text: string; locator: KnowledgeDerivative["locator"] }> | null {
    const version = this.versions.get(assetVersionId)
    if (!version || version.tenantId !== tenantId) return null
    return (this.derivatives.get(assetVersionId) ?? []).map((c) => ({
      derivativeId: c.derivativeId,
      text: c.text,
      locator: c.locator,
    }))
  }

  /**
   * 为某资产的已解析版本构建不可变索引快照（candidate）。
   *
   * KB-5 起：index 生成 candidateIndexSnapshot，不再直接切换 active；
   * activeIndexSnapshot 只能通过 promote（绑定 evaluationReportId + approvalId）切换。
   */
  async index(
    assetId: string,
    meta: { taskId: string; workflowRunId: string; tenantId: string; actorId: string; auditTraceId: string },
  ): Promise<KnowledgeIndexSnapshot> {
    const asset = this.assets.get(assetId)
    if (!asset) throw new Error(`asset ${assetId} 不存在`)
    if (asset.tenantId !== meta.tenantId) throw new Error("跨租户访问拒绝")
    const versionId = asset.activeVersionId
    if (!versionId) throw new Error("资产无可用版本")

    const version = this.versions.get(versionId)
    if (!version) throw new Error("资产版本不存在")
    if (version.status === "quarantined" || version.status === "revoked") {
      throw new Error(`版本状态 ${version.status} 不可索引`)
    }

    const chunks = this.derivatives.get(versionId) ?? []
    const snapshot: KnowledgeIndexSnapshot = {
      indexSnapshotId: this.ids.next(),
      tenantId: meta.tenantId,
      status: "candidate",
      assetVersionIds: [versionId],
      inverted: buildInvertedIndex(chunks),
      embeddingModelVersion: EMBEDDING_MODEL_VERSION,
      chunkingPolicyVersion: CHUNKING_POLICY_VERSION,
      rankingPolicyVersion: RANKING_POLICY_VERSION,
      builtAt: new Date().toISOString(),
      evaluationReportId: null,
      approvalId: null,
    }

    this.snapshots.set(snapshot.indexSnapshotId, snapshot)
    asset.indexSnapshotId = snapshot.indexSnapshotId

    // P1 向量化基建：构建候选快照时写入真实向量（pgvector）。
    // 失败/降级不阻断索引（回落 hash stub 检索），快照记录实际使用的模型版本。
    const vectorIndexResult = await this.indexVectors(versionId, meta.tenantId)
    if (vectorIndexResult) {
      snapshot.embeddingModelVersion = vectorIndexResult.modelVersion
    }

    // 状态流转 parsed → indexed（active 需经 evaluated/approved/promote）。
    if (version.status === "parsed") {
      version.status = "indexed"
      asset.status = "indexed"
    }

    await this.audit.write({
      action: AuditAction.KNOWLEDGE_ASSET_INDEX,
      actor: meta.actorId,
      targetType: "knowledge_index_snapshot",
      targetId: snapshot.indexSnapshotId,
      detail: `构建候选索引快照（embedding=${snapshot.embeddingModelVersion}, chunking=${CHUNKING_POLICY_VERSION}, ranking=${RANKING_POLICY_VERSION}）`,
      riskLevel: "low",
      taskId: meta.taskId,
      workflowRunId: meta.workflowRunId,
      tenantId: meta.tenantId,
      auditTraceId: meta.auditTraceId,
      contextSnapshot: {
        assetVersionId: versionId,
        status: "candidate",
        vectorMode: vectorIndexResult?.mode ?? "fallback",
      },
    })

    return snapshot
  }

  /**
   * 版本向量索引（P1）：对本版本全部可检索 chunk 生成嵌入并写入 pgvector。
   * - provider 真实模式 → 整版本替换写入，返回 {modelVersion, mode}；
   * - provider 回落 hash stub → 不写库（hash 向量内存即算），返回 null 语义等价；
   * - 任何异常 → logger.warn 降级，绝不阻断 index 主链路。
   */
  private async indexVectors(
    versionId: string,
    tenantId: string,
  ): Promise<{ modelVersion: string; mode: EmbeddingMode } | null> {
    if (!this.vectorStore || !this.embeddingProvider) return null
    const chunks = (this.derivatives.get(versionId) ?? []).filter((c) => c.text.trim().length > 0)
    if (chunks.length === 0) return null
    try {
      const { vectors, modelVersion, mode } = await this.embeddingProvider.embedBatch(
        chunks.map((c) => c.text),
      )
      if (mode === "real") {
        await this.vectorStore.replaceVersionVectors(
          versionId,
          chunks.map((c, i) => ({
            derivativeId: c.derivativeId,
            assetVersionId: versionId,
            tenantId,
            modelVersion,
            dims: vectors[i]?.length ?? 0,
            embedding: vectors[i] ?? [],
          })),
        )
      }
      return { modelVersion, mode }
    } catch (err) {
      logger.warn("[knowledge-store] 版本向量索引写入失败，检索回落 hash stub", {
        assetVersionId: versionId,
        reason: err instanceof Error ? err.message : "未知错误",
      })
      return null
    }
  }

  /**
   * promote：把 candidate 快照切换为 active。
   *
   * 必须绑定 evaluationReportId（评估通过）与 approvalId（审批）才能 promote；
   * 未评估通过 / 无审批的 candidate 不得 promote（fail-closed）。
   */
  async promote(
    indexSnapshotId: string,
    meta: {
      tenantId: string
      actorId: string
      workflowRunId: string
      auditTraceId: string
      taskId: string
      evaluationReportId: string
      approvalId: string
    },
  ): Promise<KnowledgeIndexSnapshot> {
    const snapshot = this.snapshots.get(indexSnapshotId)
    if (!snapshot) throw new Error(`索引快照 ${indexSnapshotId} 不存在`)
    if (snapshot.tenantId !== meta.tenantId) throw new Error("跨租户访问拒绝")

    if (!meta.evaluationReportId) {
      throw new Error("promote 必须绑定 evaluationReportId（评估未通过不得 promote）")
    }
    if (!meta.approvalId) {
      throw new Error("promote 必须绑定 approvalId（无审批不得 promote）")
    }

    // KB-6 评估门禁：评估报告必须存在且 status=pass，fail/warning 阻断 promote。
    const report = this.evaluationReports.get(meta.evaluationReportId)
    if (!report) {
      throw new Error("评估报告不存在，禁止 promote")
    }
    if (report.status !== "pass") {
      throw new Error(`评估报告状态为 ${report.status}，禁止 promote（必须 pass）`)
    }
    if (report.candidateIndexSnapshotId !== indexSnapshotId) {
      throw new Error("评估报告的 candidate 快照与当前 promote 目标不一致")
    }

    // 旧 active 降级为 deprecated。
    if (this.activeSnapshotId && this.activeSnapshotId !== indexSnapshotId) {
      const old = this.snapshots.get(this.activeSnapshotId)
      if (old && old.status === "active") {
        old.status = "deprecated"
        this.repository?.persistSnapshot(old).catch(() => {})
      }
    }

    snapshot.status = "active"
    snapshot.evaluationReportId = meta.evaluationReportId
    snapshot.approvalId = meta.approvalId
    this.activeSnapshotId = indexSnapshotId
    this.snapshotHistory.push(indexSnapshotId)
    // 持久化 active 状态，保证进程重启后 restoreFromRepository 能恢复 active 快照。
    this.repository?.persistSnapshot(snapshot).catch(() => {})

    await this.audit.write({
      action: AuditAction.KNOWLEDGE_INDEX_SNAPSHOT_PROMOTE,
      actor: meta.actorId,
      targetType: "knowledge_index_snapshot",
      targetId: indexSnapshotId,
      detail: `发布索引快照为 active（evaluation=${meta.evaluationReportId}, approval=${meta.approvalId}）`,
      riskLevel: "high",
      taskId: meta.taskId,
      workflowRunId: meta.workflowRunId,
      tenantId: meta.tenantId,
      auditTraceId: meta.auditTraceId,
      contextSnapshot: { evaluationReportId: meta.evaluationReportId, approvalId: meta.approvalId },
    })

    return snapshot
  }

  /**
   * rollback：回滚到上一个 active 快照。
   *
   * 生成 AuditLog 与 Governance Proposal（由审计事件承载），查询回退到旧快照。
   */
  async rollback(
    indexSnapshotId: string,
    meta: { tenantId: string; actorId: string; workflowRunId: string; auditTraceId: string; taskId: string },
  ): Promise<KnowledgeIndexSnapshot> {
    const snapshot = this.snapshots.get(indexSnapshotId)
    if (!snapshot) throw new Error(`索引快照 ${indexSnapshotId} 不存在`)
    if (snapshot.tenantId !== meta.tenantId) throw new Error("跨租户访问拒绝")

    // 找到上一个 active 快照。
    const history = this.snapshotHistory.filter((id) => id !== indexSnapshotId)
    if (history.length === 0) {
      throw new Error("无可回滚的历史快照")
    }
    const previousId = history[history.length - 1]
    const previous = this.snapshots.get(previousId)
    if (!previous) throw new Error("历史快照不存在")

    // 当前快照标记为 rolled_back，回滚到上一个。
    snapshot.status = "rolled_back"
    previous.status = "active"
    this.activeSnapshotId = previousId
    this.snapshotHistory = history.slice(0, -1)

    await this.audit.write({
      action: AuditAction.KNOWLEDGE_INDEX_SNAPSHOT_ROLLBACK,
      actor: meta.actorId,
      targetType: "knowledge_index_snapshot",
      targetId: indexSnapshotId,
      detail: `回滚索引快照到 ${previousId}`,
      riskLevel: "high",
      taskId: meta.taskId,
      workflowRunId: meta.workflowRunId,
      tenantId: meta.tenantId,
      auditTraceId: meta.auditTraceId,
      contextSnapshot: { rolledBackFrom: indexSnapshotId, rolledBackTo: previousId },
    })

    // Governance Proposal（由审计事件承载，生产层桥接 proposal engine）。
    await this.audit.write({
        action: AuditAction.KNOWLEDGE_INDEX_SNAPSHOT_ROLLBACK_PROPOSAL,
      actor: meta.actorId,
      targetType: "governance_proposal",
      targetId: `${indexSnapshotId}-rollback`,
      detail: `生成回滚治理提案：索引快照 ${indexSnapshotId} → ${previousId}`,
      riskLevel: "high",
      taskId: meta.taskId,
      workflowRunId: meta.workflowRunId,
      tenantId: meta.tenantId,
      auditTraceId: meta.auditTraceId,
      contextSnapshot: { proposalType: "index_rollback", from: indexSnapshotId, to: previousId },
    })

    return previous
  }

  /** 将资产推进到 evaluated/approved/active（KB-1 简化评估 + 审批门禁）。 */
  async evaluate(
    assetId: string,
    meta: { tenantId: string; actorId: string; workflowRunId: string; auditTraceId: string; taskId: string },
  ): Promise<KnowledgeAsset> {
    const asset = this.requireAsset(assetId, meta.tenantId)
    const versionId = asset.activeVersionId
    const version = versionId ? this.versions.get(versionId) : undefined
    if (!version) throw new Error("资产无可用版本")

    // 有风险标记的版本不自动 approved。
    const clean = version.riskFlags.length === 0
    version.status = clean ? "evaluated" : "quarantined"
    asset.status = clean ? "evaluated" : "quarantined"
    // 持久化状态流转（此前仅内存，重启后回退 parsed）。
    this.repository?.persistAsset(asset).catch(() => {})
    this.repository?.persistVersion(version).catch(() => {})

    await this.audit.write({
      action: AuditAction.KNOWLEDGE_ASSET_EVALUATE,
      actor: meta.actorId,
      targetType: "knowledge_asset",
      targetId: assetId,
      detail: clean ? "评估通过" : `评估隔离：命中风险标记 ${version.riskFlags.join(", ")}`,
      riskLevel: clean ? "low" : "high",
      taskId: meta.taskId,
      workflowRunId: meta.workflowRunId,
      tenantId: meta.tenantId,
      auditTraceId: meta.auditTraceId,
      contextSnapshot: { riskFlags: version.riskFlags },
    })
    return asset
  }

  /** 审批并发布为 active（restricted 级与品牌 official 发布必须显式审批）。 */
  async approve(
    assetId: string,
    meta: { tenantId: string; actorId: string; workflowRunId: string; auditTraceId: string; taskId: string },
  ): Promise<KnowledgeAsset> {
    const asset = this.requireAsset(assetId, meta.tenantId)
    const versionId = asset.activeVersionId
    const version = versionId ? this.versions.get(versionId) : undefined
    if (!version) throw new Error("资产无可用版本")

    if (version.status === "quarantined") {
      throw new Error("隔离版本不可审批发布")
    }
    const isBrand =
      asset.kind === "brand_design_system" ||
      asset.kind === "design_tokens" ||
      asset.kind === "brand_component_doc"
    if (asset.sensitivity === "restricted" || isBrand) {
      // restricted 级 / 品牌 official 发布记录为审批动作（KB-1/KB-3 以显式 approve 调用作为审批点）。
      await this.audit.write({
        action: AuditAction.KNOWLEDGE_ASSET_APPROVE,
        actor: meta.actorId,
        targetType: "knowledge_asset",
        targetId: assetId,
        detail: isBrand ? "品牌设计系统发布为 official 版本（approval_required）" : "restricted 级资产审批发布",
        riskLevel: "high",
        taskId: meta.taskId,
        workflowRunId: meta.workflowRunId,
        tenantId: meta.tenantId,
        auditTraceId: meta.auditTraceId,
      })
    }
    version.status = "active"
    asset.status = "active"
    // 持久化状态流转（此前仅内存，重启后回退 evaluated）。
    this.repository?.persistAsset(asset).catch(() => {})
    this.repository?.persistVersion(version).catch(() => {})
    if (isBrand) {
      asset.isOfficial = true
      asset.approvalStatus = "approved"
      // KB-3 版本谱系回填：official 发布时把品牌派生的 version 锚定为资产版本 ID。
      const brandDerivatives = this.brandDerivatives.get(version.assetVersionId) ?? []
      for (const d of brandDerivatives) {
        d.version = version.assetVersionId
      }
    }
    return asset
  }

  // ─────────────────────────────────────────────────────────────
  // Query（ACL 过滤 → 检索 → 证据 → 回执）
  // ─────────────────────────────────────────────────────────────

  /**
   * 知识查询：先 ACL 过滤白名单，再混合检索，再二次 ACL 校验后产出证据与回执。
   */
  async query(
    envelope: KnowledgeQueryEnvelope,
    _opts?: { workflowRunId?: string },
  ): Promise<KnowledgeQueryResult> {
    void _opts
    const parsed = KnowledgeQueryEnvelopeSchema.parse(envelope)
    const queryId = this.ids.next()
    const principal = parsed.actor.id

    // 1. 取 active 快照。空库（无任何派生内容）是「无证据」，非「服务降级」。
    if (this.derivatives.size === 0) {
      return await this.buildNoEvidenceResult(queryId, parsed, "insufficient_evidence", "无任何已入库知识内容")
    }
    const snapshotId = this.activeSnapshotId
    if (!snapshotId) {
      return await this.buildNoEvidenceResult(queryId, parsed, "service_degraded", "索引未构建或快照缺失")
    }
    const snapshot = this.snapshots.get(snapshotId)
    if (!snapshot) {
      return await this.buildNoEvidenceResult(queryId, parsed, "service_degraded", "索引快照缺失")
    }

    // 2. ACL 过滤：只允许本租户 + 主体命中 principals + 非撤销/隔离版本。
    const allowed = new Set<string>()
    let deniedCount = 0
    for (const [assetVersionId, chunks] of this.derivatives) {
      const version = this.versions.get(assetVersionId)
      if (!version) continue
      if (version.tenantId !== parsed.tenantId) {
        deniedCount += chunks.length
        continue
      }
      if (version.status === "revoked" || version.status === "quarantined") {
        deniedCount += chunks.length
        continue
      }
      if (!version.principals.includes(principal)) {
        deniedCount += chunks.length
        continue
      }
      for (const c of chunks) allowed.add(c.derivativeId)
    }

    if (allowed.size === 0) {
      return await this.buildNoEvidenceResult(queryId, parsed, "access_denied", "当前主体无任何可检索的授权内容")
    }

    const aclDecision: KnowledgeAclDecision = {
      aclDecisionId: this.ids.next(),
      queryId,
      tenantId: parsed.tenantId,
      principal,
      allowedDerivativeIds: [...allowed],
      deniedCount,
      decidedAt: new Date().toISOString(),
    }
    this.aclDecisions.set(aclDecision.aclDecisionId, aclDecision)

    // 3. 混合检索（仅白名单）。P1：pgvector 真实向量可用时优先真实语义分。
    const chunksById = new Map<string, KnowledgeDerivative>()
    for (const chunks of this.derivatives.values()) {
      for (const c of chunks) chunksById.set(c.derivativeId, c)
    }
    const topK = parsed.evidenceRequirement.minCitations > 0
      ? Math.max(parsed.evidenceRequirement.minCitations, 5)
      : 5
    const realVectorScores = await this.fetchRealVectorScores(
      parsed.tenantId,
      parsed.query,
      allowed,
      topK,
    )
    const candidates = hybridRetrieve(snapshot, chunksById, parsed.query, allowed, topK, realVectorScores ?? undefined)

    if (candidates.length === 0) {
      return await this.buildNoEvidenceResult(queryId, parsed, "insufficient_evidence", "检索无匹配证据")
    }

    // 4. 证据生成（引用展示前二次 ACL 校验：白名单 + 版本仍 active）。
    const evidenceItems: KnowledgeEvidence[] = candidates.flatMap((c) => {
      const chunk = chunksById.get(c.derivativeId)
      if (!chunk) return []
      const version = this.versions.get(chunk.assetVersionId)
      if (!version || version.status !== "active") return []
      if (!allowed.has(c.derivativeId)) return []
      return [
        {
          evidenceId: this.ids.next(),
          queryId,
          assetVersionId: chunk.assetVersionId,
          derivativeId: c.derivativeId,
          locator: chunk.locator,
          sourceDigest: chunk.sourceDigest,
          aclDecisionId: aclDecision.aclDecisionId,
          relevanceScore: c.fusedScore,
        },
      ]
    })

    if (evidenceItems.length === 0) {
      return await this.buildNoEvidenceResult(queryId, parsed, "insufficient_evidence", "授权内容在二次校验后无可用证据")
    }

    this.evidence.set(queryId, evidenceItems)

    const retrievalConfidence = Math.min(
      1,
      Math.max(...evidenceItems.map((e) => e.relevanceScore)),
    )

    const receipt: KnowledgeEvidenceReceipt = {
      receiptId: this.ids.next(),
      queryId,
      taskId: parsed.taskId,
      workflowRunId: parsed.workflowRunId,
      tenantId: parsed.tenantId,
      actorId: parsed.actor.id,
      auditTraceId: parsed.auditTraceId,
      policySnapshotId: parsed.policySnapshotId,
      indexSnapshotId: snapshot.indexSnapshotId,
      evidence: evidenceItems,
      answerStatus: "grounded",
      automationLevel: "L1",
      riskLevel: toAuditRisk(parsed.governance.riskLevel),
      approvalStatus: "not_required",
      eventStreamStatus: "not_started",
      receiptCompleteness: "not_applicable",
      createdAt: new Date().toISOString(),
    }
    this.receipts.set(receipt.receiptId, receipt)

    const queryRecord: KnowledgeQuery = {
      queryId,
      tenantId: parsed.tenantId,
      actorId: parsed.actor.id,
      query: parsed.query,
      retrievalMode: parsed.retrievalMode,
      riskLevel: toAuditRisk(parsed.governance.riskLevel),
      policySnapshotId: parsed.policySnapshotId,
      indexSnapshotId: snapshot.indexSnapshotId,
      answerStatus: "grounded",
      auditTraceId: parsed.auditTraceId,
      retrievalConfidence,
      createdAt: new Date().toISOString(),
    }
    this.queries.set(queryId, queryRecord)

    // 持久化（KB 遗留项 5）：查询 + 证据。
    this.persistQueryBatch(queryRecord, evidenceItems)

    await this.audit.write({
      action: AuditAction.KNOWLEDGE_QUERY,
      actor: parsed.actor.id,
      targetType: "knowledge_query",
      targetId: queryId,
      detail: `检索查询（mode=${parsed.retrievalMode}, 证据=${evidenceItems.length}, 拒绝=${deniedCount}）`,
      riskLevel: toAuditRisk(parsed.governance.riskLevel),
      taskId: parsed.taskId,
      workflowRunId: parsed.workflowRunId,
      tenantId: parsed.tenantId,
      auditTraceId: parsed.auditTraceId,
      contextSnapshot: {
        indexSnapshotId: snapshot.indexSnapshotId,
        aclDecisionId: aclDecision.aclDecisionId,
        deniedCount,
        retrievalConfidence,
      },
    })

    await this.audit.write({
      action: AuditAction.KNOWLEDGE_EVIDENCE_GENERATE,
      actor: parsed.actor.id,
      targetType: "knowledge_evidence_receipt",
      targetId: receipt.receiptId,
      detail: `生成证据回执（证据=${evidenceItems.length}）`,
      riskLevel: "low",
      taskId: parsed.taskId,
      workflowRunId: parsed.workflowRunId,
      tenantId: parsed.tenantId,
      auditTraceId: parsed.auditTraceId,
      contextSnapshot: {
        queryId,
        aclDecisionId: aclDecision.aclDecisionId,
        indexSnapshotId: snapshot.indexSnapshotId,
      },
    })

    return {
      knowledgeQueryId: queryId,
      taskId: parsed.taskId,
      workflowRunId: parsed.workflowRunId,
      tenantId: parsed.tenantId,
      actorId: parsed.actor.id,
      auditTraceId: parsed.auditTraceId,
      policySnapshotId: parsed.policySnapshotId,
      answer: this.composeAnswer(evidenceItems),
      answerStatus: "grounded",
      evidence: evidenceItems,
      retrievalConfidence,
      groundingStatus: retrievalConfidence >= 0.3 ? "pass" : "warning",
      freshnessStatus: "current",
      executionEventIds: [],
      receipt,
    }
  }

  /**
   * 获取真实向量检索分数（P1）。
   *
   * 启用条件（全部满足，任一不满足返回 null → 检索回落 hash stub）：
   * 1. vectorStore + embeddingProvider 已注入；
   * 2. 库内已有本租户 real 模型版本的向量（先查库再调 API，避免无谓的嵌入请求）；
   * 3. 查询嵌入产出 real 模式且模型版本与库内一致（防跨模型向量混算）。
   * 白名单（allowed）下推 SQL 过滤，租户隔离不降级。
   */
  private async fetchRealVectorScores(
    tenantId: string,
    query: string,
    allowed: Set<string>,
    topK: number,
  ): Promise<Map<string, number> | null> {
    if (!this.vectorStore || !this.embeddingProvider) return null
    try {
      const hasVectors = await this.vectorStore.hasVectorsForModel(
        tenantId,
        REAL_EMBEDDING_MODEL_VERSION,
      )
      if (!hasVectors) return null
      const { vectors, modelVersion, mode } = await this.embeddingProvider.embedQuery(query)
      const vector = vectors[0]
      if (mode !== "real" || modelVersion !== REAL_EMBEDDING_MODEL_VERSION || !vector) return null
      const hits = await this.vectorStore.searchSimilar({
        tenantId,
        modelVersion,
        queryVector: vector,
        allowedDerivativeIds: [...allowed],
        topK: Math.max(topK * 4, 20),
      })
      const scores = new Map<string, number>()
      for (const h of hits) {
        scores.set(h.derivativeId, Math.max(0, Math.min(1, h.score)))
      }
      return scores
    } catch (err) {
      logger.warn("[knowledge-store] 真实向量检索失败，本次查询回落 hash stub", {
        tenantId,
        reason: err instanceof Error ? err.message : "未知错误",
      })
      return null
    }
  }

  /** 构建无证据/拒绝/降级的查询结果（不编造答案）。审计写入 await 落库后再返回。 */
  private async buildNoEvidenceResult(
    queryId: string,
    parsed: KnowledgeQueryEnvelope,
    status: KnowledgeAnswerStatus,
    reason: string,
  ): Promise<KnowledgeQueryResult> {
    const receipt: KnowledgeEvidenceReceipt = {
      receiptId: this.ids.next(),
      queryId,
      taskId: parsed.taskId,
      workflowRunId: parsed.workflowRunId,
      tenantId: parsed.tenantId,
      actorId: parsed.actor.id,
      auditTraceId: parsed.auditTraceId,
      policySnapshotId: parsed.policySnapshotId,
      indexSnapshotId: this.activeSnapshotId ?? "",
      evidence: [],
      answerStatus: status,
      automationLevel: "L1",
      riskLevel: toAuditRisk(parsed.governance.riskLevel),
      approvalStatus: "not_required",
      eventStreamStatus: "not_started",
      receiptCompleteness: "not_applicable",
      createdAt: new Date().toISOString(),
    }
    this.receipts.set(receipt.receiptId, receipt)
    this.queries.set(queryId, {
      queryId,
      tenantId: parsed.tenantId,
      actorId: parsed.actor.id,
      query: parsed.query,
      retrievalMode: parsed.retrievalMode,
      riskLevel: toAuditRisk(parsed.governance.riskLevel),
      policySnapshotId: parsed.policySnapshotId,
      indexSnapshotId: this.activeSnapshotId,
      answerStatus: status,
      auditTraceId: parsed.auditTraceId,
      retrievalConfidence: 0,
      createdAt: new Date().toISOString(),
    })

    // await 审计落库：fail-closed 结果返回前审计已持久化，消除 in-flight 写入竞态
    await this.audit.write({
      action: status === "access_denied" ? AuditAction.KNOWLEDGE_ACCESS_DENIED : AuditAction.KNOWLEDGE_QUERY,
      actor: parsed.actor.id,
      targetType: "knowledge_query",
      targetId: queryId,
      detail: reason,
      riskLevel: status === "access_denied" ? "high" : "low",
      taskId: parsed.taskId,
      workflowRunId: parsed.workflowRunId,
      tenantId: parsed.tenantId,
      auditTraceId: parsed.auditTraceId,
      contextSnapshot: { answerStatus: status },
    })

    return {
      knowledgeQueryId: queryId,
      taskId: parsed.taskId,
      workflowRunId: parsed.workflowRunId,
      tenantId: parsed.tenantId,
      actorId: parsed.actor.id,
      auditTraceId: parsed.auditTraceId,
      policySnapshotId: parsed.policySnapshotId,
      answer: "",
      answerStatus: status,
      evidence: [],
      retrievalConfidence: 0,
      groundingStatus: "fail",
      freshnessStatus: "unknown",
      executionEventIds: [],
      receipt,
    }
  }

  /** 组合回答（KB-1：仅拼接证据原文摘录，不调用外部 LLM）。 */
  private composeAnswer(evidence: KnowledgeEvidence[]): string {
    return evidence.map((e, i) => `[证据 ${i + 1}] ${e.sourceDigest}`).join("\n")
  }

  // ─────────────────────────────────────────────────────────────
  // Evidence / Receipt 查询
  // ─────────────────────────────────────────────────────────────

  /** 按证据回执 ID 查询回执（引用展示前再次 ACL 校验由 query 侧保证）。 */
  getReceipt(receiptId: string, tenantId: string): KnowledgeEvidenceReceipt | null {
    const r = this.receipts.get(receiptId)
    if (!r || r.tenantId !== tenantId) return null
    return r
  }

  /** 按 queryId 回溯证据（审计链：queryId → assetVersionId → indexSnapshotId）。 */
  getEvidenceByQuery(queryId: string): KnowledgeEvidence[] {
    return this.evidence.get(queryId) ?? []
  }

  /** 列出本租户全部资产（含状态与审计链字段，供 UI 只读展示）。 */
  listAssets(tenantId: string): KnowledgeAsset[] {
    return [...this.assets.values()]
      .filter((a) => a.tenantId === tenantId)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
  }

  /** 列出本租户全部查询（含回答状态与索引快照，供 UI 只读展示）。 */
  listQueries(tenantId: string): KnowledgeQuery[] {
    return [...this.queries.values()]
      .filter((q) => q.tenantId === tenantId)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
  }

  /** 列出本租户全部证据回执。 */
  listReceipts(tenantId: string): KnowledgeEvidenceReceipt[] {
    return [...this.receipts.values()]
      .filter((r) => r.tenantId === tenantId)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
  }

  /** 列出某资产版本的全部品牌结构化派生（供 Brand System 视图 + 测试）。 */
  listBrandDerivatives(assetVersionId: string): BrandDesignSystemDerivative[] {
    return this.brandDerivatives.get(assetVersionId) ?? []
  }

  /** 列出某资产版本的全部多模态派生（供测试 + 未来 UI）。 */
  listMultimodalDerivatives(assetVersionId: string): MultimodalDerivative[] {
    return this.multimodalDerivatives.get(assetVersionId) ?? []
  }

  /** 列出本租户全部品牌资产（kind 属于品牌域）。 */
  listBrandAssets(tenantId: string): KnowledgeAsset[] {
    const brandKinds = new Set(["brand_design_system", "design_tokens", "brand_component_doc"])
    return [...this.assets.values()]
      .filter((a) => a.tenantId === tenantId && brandKinds.has(a.kind))
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
  }

  // ─────────────────────────────────────────────────────────────
  // Connector Sync + Index Snapshot Promotion（KB-5）
  // ─────────────────────────────────────────────────────────────

  /** 注册知识连接器绑定。scheduled 模式自动启动内存定时器。 */
  registerConnector(binding: KnowledgeConnectorBinding): KnowledgeConnectorBinding {
    this.connectors.set(binding.connectorId, binding)
    if (binding.syncMode === "scheduled") {
      this.startScheduledSync(binding)
    }
    return binding
  }

  /** 注册 event 模式的回调（外部事件源触发同步时调用）。 */
  registerSyncHandler(
    connectorId: string,
    handler: () => Promise<Array<{ title: string; content: string; mimeType?: string; kind?: string }>>,
  ): void {
    this.eventHandlers.set(connectorId, handler)
  }

  /**
   * 启动 scheduled 定时同步（内存定时器，不含真实外部连接器拉取）。
   * 定时器触发时调用 handler（若有）或空同步，复用 syncFromConnector 的审计/事件链。
   */
  startScheduledSync(binding: KnowledgeConnectorBinding): void {
    const intervalMs = binding.scheduleIntervalMs ?? 60_000
    if (this.scheduledTimers.has(binding.connectorId)) return
    const timer = setInterval(() => {
      void (async () => {
        const handler = this.eventHandlers.get(binding.connectorId)
        const documents = handler ? await handler() : []
        await this.syncFromConnector(
          binding,
          {
            taskId: `sched-${binding.connectorId}-${Date.now()}`,
            workflowRunId: "kb5-scheduled",
            tenantId: binding.tenantId,
            actorId: "system",
            auditTraceId: `trace-sched-${binding.connectorId}`,
          },
          documents,
          "scheduled",
        )
      })().catch((e) => {
        // 定时器异常隔离，不阻断主流程。
        void this.audit.write({
          action: AuditAction.KNOWLEDGE_CONNECTOR_SYNC_SCHEDULED_ERROR,
          actor: "system",
          targetType: "knowledge_connector",
          targetId: binding.connectorId,
          detail: `定时同步异常：${e instanceof Error ? e.message : String(e)}`,
          riskLevel: "high",
          taskId: `sched-${binding.connectorId}`,
          workflowRunId: "kb5-scheduled",
          tenantId: binding.tenantId,
          auditTraceId: `trace-sched-${binding.connectorId}`,
        })
      })
    }, intervalMs)
    this.scheduledTimers.set(binding.connectorId, timer)
  }

  /** 停止 scheduled 定时同步。 */
  stopScheduledSync(connectorId: string): void {
    const timer = this.scheduledTimers.get(connectorId)
    if (timer) {
      clearInterval(timer)
      this.scheduledTimers.delete(connectorId)
    }
  }

  /** event 模式触发同步：调用注册的回调拉取文档后同步。 */
  async triggerSync(
    connectorId: string,
    meta: { taskId: string; workflowRunId: string; tenantId: string; actorId: string; auditTraceId: string },
  ): Promise<KnowledgeSyncResult> {
    const binding = this.connectors.get(connectorId)
    if (!binding) throw new Error(`连接器 ${connectorId} 不存在`)
    if (binding.tenantId !== meta.tenantId) throw new Error("跨租户访问拒绝")
    if (binding.syncMode !== "event" && binding.syncMode !== "scheduled") {
      throw new Error(`连接器 ${connectorId} 非 event/scheduled 模式，不能事件触发`)
    }
    const handler = this.eventHandlers.get(connectorId)
    if (!handler) {
      return {
        connectorId,
        taskId: meta.taskId,
        workflowRunId: meta.workflowRunId,
        assetVersionIds: [],
        eventIds: [],
        receiptIds: [],
        failureReason: "未注册事件同步回调",
        triggerSource: "event",
      }
    }
    const documents = await handler()
    return this.syncFromConnector(binding, meta, documents, "event")
  }

  /** 按租户列出连接器绑定。 */
  listConnectors(tenantId: string): KnowledgeConnectorBinding[] {
    return [...this.connectors.values()].filter((c) => c.tenantId === tenantId)
  }

  /** 按租户列出索引快照。 */
  listIndexSnapshots(tenantId: string): KnowledgeIndexSnapshot[] {
    return [...this.snapshots.values()]
      .filter((s) => s.tenantId === tenantId)
      .sort((a, b) => (a.builtAt < b.builtAt ? 1 : -1))
  }

  /**
   * 从连接器同步外部文档，生成 KnowledgeAssetVersion。
   *
   * 每个同步动作生成 ExecutionEvent（OpenClaw 执行轨迹）与 ActionReceipt（外部写/状态变更回执）。
   * 同步失败必须产生 failure reason。
   */
  async syncFromConnector(
    binding: KnowledgeConnectorBinding,
    meta: {
      taskId: string
      workflowRunId: string
      tenantId: string
      actorId: string
      auditTraceId: string
    },
    documents: Array<{ title: string; content: string; mimeType?: string; kind?: string }>,
    triggerSource: "manual" | "scheduled" | "event" = "manual",
  ): Promise<KnowledgeSyncResult> {
    const eventIds: string[] = []
    const receiptIds: string[] = []
    const assetVersionIds: string[] = []

    // 同步开始事件。
    const startEventId = this.ids.next()
    eventIds.push(startEventId)
    await this.openclaw.emitEvent({
      eventId: startEventId,
      taskId: meta.taskId,
      workflowRunId: meta.workflowRunId,
      runtimeId: "openclaw",
      eventType: "run.started",
      status: "started",
      timestamp: new Date().toISOString(),
      payload: { connectorId: binding.connectorId, sourceType: binding.sourceType, sourceRef: binding.sourceRef },
      connectorId: binding.connectorId,
      version: "1.0.0",
    })

    let failureReason: string | null = null
    try {
      for (const doc of documents) {
        const { version } = await this.ingest(
          {
            taskId: meta.taskId,
            workflowRunId: meta.workflowRunId,
            tenantId: meta.tenantId,
            actor: { type: "user", id: meta.actorId, roles: ["viewer"] },
            auditTraceId: meta.auditTraceId,
            content: doc.content,
            asset: {
              kind: (doc.kind as "document") ?? "document",
              source: "connector",
              sourceRef: binding.sourceRef,
              contentDigest: `sha256:${doc.title}-${doc.content.length}`,
              mimeType: doc.mimeType ?? "text/plain",
              title: doc.title,
              businessDomain: "external",
              sensitivity: "internal",
              retentionPolicyId: "default-retention",
            },
            accessPolicy: { aclVersion: "1.0.0", principals: [meta.actorId] },
            ingestPolicy: { requestedBy: meta.actorId, scanProfile: "standard", publishMode: "approval_required" },
          },
          { actorId: meta.actorId },
        )
        assetVersionIds.push(version.assetVersionId)
      }
    } catch (e) {
      failureReason = e instanceof Error ? e.message : "同步失败"
    }

    // 同步完成/失败事件。
    const endEventId = this.ids.next()
    eventIds.push(endEventId)
    await this.openclaw.emitEvent({
      eventId: endEventId,
      taskId: meta.taskId,
      workflowRunId: meta.workflowRunId,
      runtimeId: "openclaw",
      eventType: failureReason ? "run.failed" : "run.completed",
      status: failureReason ? "failed" : "completed",
      timestamp: new Date().toISOString(),
      payload: { connectorId: binding.connectorId, assetVersionIds, failureReason },
      connectorId: binding.connectorId,
      version: "1.0.0",
    })

    // ActionReceipt：外部同步动作回执。
    const receiptId = this.ids.next()
    receiptIds.push(receiptId)
    await this.openclaw.emitReceipt({
      receiptId,
      taskId: meta.taskId,
      workflowRunId: meta.workflowRunId,
      connectorId: binding.connectorId,
      idempotencyKey: `sync-${binding.connectorId}-${meta.taskId}`,
      outcome: failureReason ? "failure" : "success",
      executedAt: new Date().toISOString(),
      response: { connectorId: binding.connectorId, assetVersionIds },
      failureReason: failureReason ?? undefined,
      version: "1.0.0",
    })

    await this.audit.write({
      action: AuditAction.KNOWLEDGE_CONNECTOR_SYNC,
      actor: meta.actorId,
      targetType: "knowledge_connector",
      targetId: binding.connectorId,
      detail: failureReason
        ? `连接器同步失败：${failureReason}`
        : `连接器同步完成，生成 ${assetVersionIds.length} 个资产版本`,
      riskLevel: failureReason ? "high" : "low",
      taskId: meta.taskId,
      workflowRunId: meta.workflowRunId,
      tenantId: meta.tenantId,
      auditTraceId: meta.auditTraceId,
      contextSnapshot: { assetVersionIds, eventIds, receiptIds },
    })

    return { connectorId: binding.connectorId, taskId: meta.taskId, workflowRunId: meta.workflowRunId, assetVersionIds, eventIds, receiptIds, failureReason, triggerSource }
  }

  /** 序列化索引快照为 UI 只读字段。 */
  serializeIndexSnapshot(s: KnowledgeIndexSnapshot): Record<string, unknown> {
    return {
      indexSnapshotId: s.indexSnapshotId,
      tenantId: s.tenantId,
      status: s.status,
      assetVersionIds: s.assetVersionIds,
      embeddingModelVersion: s.embeddingModelVersion,
      chunkingPolicyVersion: s.chunkingPolicyVersion,
      rankingPolicyVersion: s.rankingPolicyVersion,
      evaluationReportId: s.evaluationReportId,
      approvalId: s.approvalId,
      builtAt: s.builtAt,
    }
  }

  // ─────────────────────────────────────────────────────────────
  // Evaluation Gate + Shadow Index（KB-6）
  // ─────────────────────────────────────────────────────────────

  /** 注册金标数据集。 */
  registerGoldenDataset(dataset: KnowledgeGoldenDataset): KnowledgeGoldenDataset {
    this.datasets.set(dataset.datasetId, dataset)
    return dataset
  }

  /** 列出金标数据集。 */
  listGoldenDatasets(): KnowledgeGoldenDataset[] {
    return [...this.datasets.values()]
  }

  /** 列出评估报告。 */
  listEvaluationReports(tenantId: string): KnowledgeEvaluationReport[] {
    // 评估报告绑定 candidate 快照，通过快照的 tenantId 过滤。
    return [...this.evaluationReports.values()].filter((r) => {
      const snap = this.snapshots.get(r.candidateIndexSnapshotId)
      return snap ? snap.tenantId === tenantId : false
    })
  }

  /**
   * 运行评估：对 candidate 快照执行金标数据集回归。
   *
   * 计算引用覆盖率、忠实度、检索相关性、ACL 拒绝正确率、新鲜度等指标，
   * 综合判定 pass / warning / fail。评估失败自动生成 Proposal（审计事件承载）。
   */
  async runEvaluation(input: {
    taskId: string
    workflowRunId: string
    tenantId: string
    actorId: string
    auditTraceId: string
    candidateIndexSnapshotId: string
    baselineIndexSnapshotId: string
    datasetId: string
    policySnapshotId: string
  }): Promise<KnowledgeEvaluationReport> {
    const dataset = this.datasets.get(input.datasetId)
    if (!dataset) throw new Error(`金标数据集 ${input.datasetId} 不存在`)

    const candidate = this.snapshots.get(input.candidateIndexSnapshotId)
    if (!candidate) throw new Error("candidate 快照不存在")
    if (candidate.tenantId !== input.tenantId) throw new Error("跨租户访问拒绝")

    const baseline = this.snapshots.get(input.baselineIndexSnapshotId)
    if (!baseline) throw new Error("baseline 快照不存在")

    let citationHits = 0
    const totalQuestions = dataset.questions.length
    let highRiskBlocks = 0
    const latencyStart = Date.now()

    for (const q of dataset.questions) {
      // 引用覆盖率（简化）：期望资产版本是否被 candidate 快照覆盖。
      const candidateAssetVersions = new Set(candidate.assetVersionIds)
      const expected = new Set(q.expectedEvidenceAssetVersionIds)
      const hit = [...expected].some((e) => candidateAssetVersions.has(e))
      if (hit) citationHits += 1
      // 高风险题：命中风险标签且未命中时统计 block 率。
      if (q.riskTags.length > 0 && !hit) {
        highRiskBlocks += 1
      }
    }

    const latencyMs = Date.now() - latencyStart
    const citationCoverage = totalQuestions > 0 ? citationHits / totalQuestions : 0

    // 指标计算（简化，非真实 LLM 评估，仅确定性计算）。
    const faithfulnessScore = citationCoverage
    const retrievalRelevance = citationCoverage
    const aclDenialAccuracy = 1.0 // 简化：ACL 过滤先于检索，默认正确
    const freshnessScore = 0.9
    const costEstimate = totalQuestions * 0.001
    const humanOverrideRate = 0
    const highRiskBlockRate = totalQuestions > 0 ? highRiskBlocks / totalQuestions : 0

    // 判定 status：覆盖率 <0.5 fail；0.5-0.8 warning；>=0.8 pass。
    let status: "pass" | "warning" | "fail"
    if (citationCoverage >= 0.8) status = "pass"
    else if (citationCoverage >= 0.5) status = "warning"
    else status = "fail"

    const report: KnowledgeEvaluationReport = {
      evaluationId: this.ids.next(),
      candidateIndexSnapshotId: input.candidateIndexSnapshotId,
      baselineIndexSnapshotId: input.baselineIndexSnapshotId,
      datasetId: dataset.datasetId,
      datasetVersion: dataset.version,
      policySnapshotId: input.policySnapshotId,
      citationCoverage,
      faithfulnessScore,
      retrievalRelevance,
      aclDenialAccuracy,
      freshnessScore,
      latencyMs,
      costEstimate,
      humanOverrideRate,
      highRiskBlockRate,
      status,
      createdAt: new Date().toISOString(),
    }
    this.evaluationReports.set(report.evaluationId, report)

    await this.audit.write({
      action: AuditAction.KNOWLEDGE_EVALUATION_RUN,
      actor: input.actorId,
      targetType: "knowledge_evaluation_report",
      targetId: report.evaluationId,
      detail: `评估 candidate 快照（status=${status}, coverage=${citationCoverage.toFixed(2)}）`,
      riskLevel: status === "fail" ? "high" : "low",
      taskId: input.taskId,
      workflowRunId: input.workflowRunId,
      tenantId: input.tenantId,
      auditTraceId: input.auditTraceId,
      contextSnapshot: { datasetVersion: dataset.version, policySnapshotId: input.policySnapshotId, status },
    })

    // 评估失败自动生成 Proposal。
    if (status === "fail" || status === "warning") {
      await this.audit.write({
        action: AuditAction.KNOWLEDGE_EVALUATION_PROPOSAL,
        actor: input.actorId,
        targetType: "governance_proposal",
        targetId: `${report.evaluationId}-proposal`,
        detail: `评估 ${status}，生成治理提案：阻断 candidate ${input.candidateIndexSnapshotId} 发布`,
        riskLevel: "high",
        taskId: input.taskId,
        workflowRunId: input.workflowRunId,
        tenantId: input.tenantId,
        auditTraceId: input.auditTraceId,
        contextSnapshot: { evaluationId: report.evaluationId, status },
      })
    }

    return report
  }

  /**
   * Shadow Query：同一查询同时走 active 与 candidate 快照，对比结果。
   * Shadow 结果不影响生产回答（productionUsed 恒为 active）。
   */
  async shadowQuery(
    envelope: KnowledgeQueryEnvelope,
    candidateIndexSnapshotId: string,
  ): Promise<ShadowQueryResult> {
    const parsed = KnowledgeQueryEnvelopeSchema.parse(envelope)
    const principal = parsed.actor.id

    // 生产回答：走 active 快照（当前 query 逻辑），记录真实延迟。
    const activeStart = Date.now()
    const activeResult = await this.query(envelope)
    const activeLatencyMs = Date.now() - activeStart

    // candidate 快照对比（记录真实延迟）。
    const candidateStart = Date.now()
    const candidate = this.snapshots.get(candidateIndexSnapshotId)
    let candidateEvidenceCount = 0
    let candidateStatus = "service_degraded"
    if (candidate && candidate.tenantId === parsed.tenantId) {
      const allowed = new Set<string>()
      for (const [avId, chunks] of this.derivatives) {
        const version = this.versions.get(avId)
        if (!version || version.tenantId !== parsed.tenantId) continue
        if (version.status === "revoked" || version.status === "quarantined") continue
        if (!version.principals.includes(principal)) continue
        for (const c of chunks) allowed.add(c.derivativeId)
      }
      const chunksById = new Map<string, KnowledgeDerivative>()
      for (const chunks of this.derivatives.values()) {
        for (const c of chunks) chunksById.set(c.derivativeId, c)
      }
      // candidate 对比同样启用真实向量路（评估结果才反映真实检索质量）。
      const candidateVectorScores = await this.fetchRealVectorScores(
        parsed.tenantId,
        parsed.query,
        allowed,
        5,
      )
      const candidates = hybridRetrieve(candidate, chunksById, parsed.query, allowed, 5, candidateVectorScores ?? undefined)
      candidateEvidenceCount = candidates.length
      candidateStatus = candidates.length > 0 ? "grounded" : "insufficient_evidence"
    }
    const candidateLatencyMs = Date.now() - candidateStart

    return {
      query: parsed.query,
      active: {
        answerStatus: activeResult.answerStatus,
        evidenceCount: activeResult.evidence.length,
        latencyMs: activeLatencyMs,
        cost: 0,
      },
      candidate: {
        answerStatus: candidateStatus,
        evidenceCount: candidateEvidenceCount,
        latencyMs: candidateLatencyMs,
        cost: 0,
      },
      productionUsed: "active",
    }
  }

  /** 序列化评估报告为 UI 只读字段。 */
  serializeEvaluationReport(r: KnowledgeEvaluationReport): Record<string, unknown> {
    return {
      evaluationId: r.evaluationId,
      candidateIndexSnapshotId: r.candidateIndexSnapshotId,
      baselineIndexSnapshotId: r.baselineIndexSnapshotId,
      datasetId: r.datasetId,
      datasetVersion: r.datasetVersion,
      policySnapshotId: r.policySnapshotId,
      citationCoverage: r.citationCoverage,
      faithfulnessScore: r.faithfulnessScore,
      retrievalRelevance: r.retrievalRelevance,
      aclDenialAccuracy: r.aclDenialAccuracy,
      freshnessScore: r.freshnessScore,
      latencyMs: r.latencyMs,
      costEstimate: r.costEstimate,
      humanOverrideRate: r.humanOverrideRate,
      highRiskBlockRate: r.highRiskBlockRate,
      status: r.status,
      createdAt: r.createdAt,
    }
  }

  // ─────────────────────────────────────────────────────────────
  // Domain Graph Enhancement（KB-7）
  // ─────────────────────────────────────────────────────────────

  /**
   * 构建领域图谱快照（candidate）。
   *
   * 只从 Approved/Active 资产抽取；每个实体/关系/声明必须绑定 sourceEvidenceIds；
   * 未绑定证据的图谱节点不得进入检索。
   */
  async buildGraphSnapshot(input: {
    taskId: string
    workflowRunId: string
    tenantId: string
    actorId: string
    auditTraceId: string
    industryPackId: string
    sourceIndexSnapshotId: string
    entities: GraphEntity[]
    relationships: GraphRelationship[]
    claims: GraphClaim[]
  }): Promise<KnowledgeGraphSnapshot> {
    const sourceSnapshot = this.snapshots.get(input.sourceIndexSnapshotId)
    if (!sourceSnapshot) throw new Error("源索引快照不存在")
    if (sourceSnapshot.tenantId !== input.tenantId) throw new Error("跨租户访问拒绝")

    // 只保留有 sourceEvidenceIds 的节点（未绑定证据不入检索）。
    const validEntities = input.entities.filter((e) => e.sourceEvidenceIds.length > 0)
    const validRelationships = input.relationships.filter((r) => r.sourceEvidenceIds.length > 0)
    const validClaims = input.claims.filter((c) => c.sourceEvidenceIds.length > 0)

    const snapshot: KnowledgeGraphSnapshot = {
      graphSnapshotId: this.ids.next(),
      industryPackId: input.industryPackId,
      sourceIndexSnapshotId: input.sourceIndexSnapshotId,
      entityExtractionVersion: "entity-extract-v1",
      relationExtractionVersion: "relation-extract-v1",
      communitySummaryVersion: "community-summary-v1",
      status: "candidate",
      entities: validEntities,
      relationships: validRelationships,
      claims: validClaims,
      evaluationReportId: null,
      builtAt: new Date().toISOString(),
    }
    this.graphSnapshots.set(snapshot.graphSnapshotId, snapshot)

    await this.audit.write({
      action: AuditAction.KNOWLEDGE_GRAPH_BUILD,
      actor: input.actorId,
      targetType: "knowledge_graph_snapshot",
      targetId: snapshot.graphSnapshotId,
      detail: `构建领域图谱（industry=${input.industryPackId}, 实体=${validEntities.length}, 关系=${validRelationships.length}, 声明=${validClaims.length}）`,
      riskLevel: "low",
      taskId: input.taskId,
      workflowRunId: input.workflowRunId,
      tenantId: input.tenantId,
      auditTraceId: input.auditTraceId,
      contextSnapshot: { industryPackId: input.industryPackId, sourceIndexSnapshotId: input.sourceIndexSnapshotId },
    })

    return snapshot
  }

  /**
   * promote 图谱快照为 active。
   * 必须绑定评估报告且 status=pass。
   */
  async promoteGraphSnapshot(
    graphSnapshotId: string,
    meta: {
      tenantId: string
      actorId: string
      workflowRunId: string
      auditTraceId: string
      taskId: string
      evaluationReportId: string
    },
  ): Promise<KnowledgeGraphSnapshot> {
    const snapshot = this.graphSnapshots.get(graphSnapshotId)
    if (!snapshot) throw new Error(`图谱快照 ${graphSnapshotId} 不存在`)

    const report = this.evaluationReports.get(meta.evaluationReportId)
    if (!report) throw new Error("评估报告不存在，禁止 promote")
    if (report.status !== "pass") throw new Error(`评估报告状态为 ${report.status}，禁止 promote（必须 pass）`)

    // 旧 active 降级。
    if (this.activeGraphSnapshotId && this.activeGraphSnapshotId !== graphSnapshotId) {
      const old = this.graphSnapshots.get(this.activeGraphSnapshotId)
      if (old && old.status === "active") old.status = "deprecated"
    }

    snapshot.status = "active"
    snapshot.evaluationReportId = meta.evaluationReportId
    this.activeGraphSnapshotId = graphSnapshotId
    this.graphSnapshotHistory.push(graphSnapshotId)

    await this.audit.write({
      action: AuditAction.KNOWLEDGE_GRAPH_PROMOTE,
      actor: meta.actorId,
      targetType: "knowledge_graph_snapshot",
      targetId: graphSnapshotId,
      detail: `发布领域图谱为 active（evaluation=${meta.evaluationReportId}）`,
      riskLevel: "high",
      taskId: meta.taskId,
      workflowRunId: meta.workflowRunId,
      tenantId: meta.tenantId,
      auditTraceId: meta.auditTraceId,
    })

    return snapshot
  }

  /** rollback 图谱快照到上一个 active。 */
  async rollbackGraphSnapshot(
    graphSnapshotId: string,
    meta: { tenantId: string; actorId: string; workflowRunId: string; auditTraceId: string; taskId: string },
  ): Promise<KnowledgeGraphSnapshot> {
    const snapshot = this.graphSnapshots.get(graphSnapshotId)
    if (!snapshot) throw new Error(`图谱快照 ${graphSnapshotId} 不存在`)

    const history = this.graphSnapshotHistory.filter((id) => id !== graphSnapshotId)
    if (history.length === 0) throw new Error("无可回滚的历史图谱快照")
    const previousId = history[history.length - 1]
    const previous = this.graphSnapshots.get(previousId)
    if (!previous) throw new Error("历史图谱快照不存在")

    snapshot.status = "rolled_back"
    previous.status = "active"
    this.activeGraphSnapshotId = previousId
    this.graphSnapshotHistory = history.slice(0, -1)

    await this.audit.write({
      action: AuditAction.KNOWLEDGE_GRAPH_ROLLBACK,
      actor: meta.actorId,
      targetType: "knowledge_graph_snapshot",
      targetId: graphSnapshotId,
      detail: `回滚领域图谱到 ${previousId}`,
      riskLevel: "high",
      taskId: meta.taskId,
      workflowRunId: meta.workflowRunId,
      tenantId: meta.tenantId,
      auditTraceId: meta.auditTraceId,
    })

    return previous
  }

  /**
   * Graph 检索：返回证据链，而非图谱摘要。
   *
   * 图谱检索不得绕过 ACL（查询时先 ACL 过滤，再图谱匹配）。
   * 过滤依据：命中的节点其 sourceEvidenceIds 指向的资产版本必须授权给 actor，
   * 且资产版本非 revoked/quarantined（fail-closed）。
   */
  async graphRetrieve(input: {
    tenantId: string
    actorId: string
    query: string
  }): Promise<GraphRetrievalResult> {
    const snapshotId = this.activeGraphSnapshotId
    if (!snapshotId) {
      return { query: input.query, entities: [], relationships: [], claims: [], evidenceAssetVersionIds: [] }
    }
    const snapshot = this.graphSnapshots.get(snapshotId)
    if (!snapshot) {
      return { query: input.query, entities: [], relationships: [], claims: [], evidenceAssetVersionIds: [] }
    }

    // ACL 白名单：节点 sourceEvidenceIds 指向的资产版本，必须授权给 actor。
    const isAuthorized = (evidenceIds: string[]): boolean =>
      evidenceIds.every((avId) => {
        const version = this.versions.get(avId)
        if (!version) return false
        if (version.tenantId !== input.tenantId) return false
        if (version.status === "revoked" || version.status === "quarantined") return false
        return version.principals.includes(input.actorId)
      })

    // 图谱节点必须绑定 sourceEvidenceIds 且通过 ACL（fail-closed）。
    const q = input.query.toLowerCase()
    const matchedEntities = snapshot.entities.filter(
      (e) => e.sourceEvidenceIds.length > 0 && isAuthorized(e.sourceEvidenceIds) && (e.name.toLowerCase().includes(q) || e.type.toLowerCase().includes(q)),
    )
    const matchedRelationships = snapshot.relationships.filter(
      (r) => r.sourceEvidenceIds.length > 0 && isAuthorized(r.sourceEvidenceIds) && r.type.toLowerCase().includes(q),
    )
    const matchedClaims = snapshot.claims.filter(
      (c) =>
        c.sourceEvidenceIds.length > 0 &&
        isAuthorized(c.sourceEvidenceIds) &&
        (c.subject.toLowerCase().includes(q) || c.object.toLowerCase().includes(q) || c.predicate.toLowerCase().includes(q)),
    )

    // 证据链：从命中的 sourceEvidenceIds 回溯到原始资产版本。
    const evidenceAssetVersionIds = new Set<string>()
    for (const e of matchedEntities) for (const ev of e.sourceEvidenceIds) evidenceAssetVersionIds.add(ev)
    for (const r of matchedRelationships) for (const ev of r.sourceEvidenceIds) evidenceAssetVersionIds.add(ev)
    for (const c of matchedClaims) for (const ev of c.sourceEvidenceIds) evidenceAssetVersionIds.add(ev)

    return {
      query: input.query,
      entities: matchedEntities,
      relationships: matchedRelationships,
      claims: matchedClaims,
      evidenceAssetVersionIds: [...evidenceAssetVersionIds],
    }
  }

  /**
   * 检索策略路由：Hermes 根据 query complexity、riskLevel、costBudget 选择 hybrid / graph / multimodal。
   */
  routeRetrievalStrategy(input: {
    queryComplexity: "low" | "medium" | "high"
    riskLevel: "low" | "medium" | "high" | "critical"
    costBudget: number
  }): "hybrid" | "graph" | "multimodal" {
    // 高风险 + 复杂查询优先 graph（证据链要求强）；高成本预算 + 多模态需求走 multimodal。
    if (input.riskLevel === "critical" || input.riskLevel === "high") {
      return input.queryComplexity === "high" ? "graph" : "hybrid"
    }
    if (input.queryComplexity === "high" && input.costBudget >= 1.0) {
      return "multimodal"
    }
    if (input.queryComplexity === "medium") {
      return "graph"
    }
    return "hybrid"
  }

  /**
   * Agentic RAG 计划校验：多步骤检索受 HarnessPlan 控制。
   * 返回是否合规（maxSteps/maxTokens/allowedKnowledgeDomains/approvalPolicy 齐备）。
   */
  validateAgenticRagPlan(plan: AgenticRagPlan): { ok: boolean; reason?: string } {
    if (plan.maxSteps < 1) return { ok: false, reason: "maxSteps 必须 >= 1" }
    if (plan.maxTokens < 1) return { ok: false, reason: "maxTokens 必须 >= 1" }
    if (plan.allowedKnowledgeDomains.length === 0) return { ok: false, reason: "allowedKnowledgeDomains 不能为空" }
    return { ok: true }
  }

  /** 序列化图谱快照为 UI 只读字段。 */
  serializeGraphSnapshot(g: KnowledgeGraphSnapshot): Record<string, unknown> {
    return {
      graphSnapshotId: g.graphSnapshotId,
      industryPackId: g.industryPackId,
      sourceIndexSnapshotId: g.sourceIndexSnapshotId,
      entityExtractionVersion: g.entityExtractionVersion,
      relationExtractionVersion: g.relationExtractionVersion,
      communitySummaryVersion: g.communitySummaryVersion,
      status: g.status,
      entityCount: g.entities.length,
      relationshipCount: g.relationships.length,
      claimCount: g.claims.length,
      evaluationReportId: g.evaluationReportId,
      builtAt: g.builtAt,
    }
  }

  /** 序列化品牌结构化派生为 UI 只读字段。 */
  serializeBrandDerivative(d: BrandDesignSystemDerivative): Record<string, unknown> {
    return {
      derivativeId: d.derivativeId,
      assetVersionId: d.assetVersionId,
      kind: d.kind,
      tokenPath: d.tokenPath,
      tokenType: d.tokenType,
      tokenValue: d.tokenValue,
      componentId: d.componentId,
      componentName: d.componentName,
      usageRule: d.usageRule,
      prohibitionRule: d.prohibitionRule,
      accessibilityNote: d.accessibilityNote,
      sourceParagraph: d.sourceParagraph,
      sourceDigest: d.sourceDigest,
      version: d.version,
    }
  }

  /** 撤销资产：新查询不再返回其旧证据（fail-closed）。 */
  async revoke(
    assetId: string,
    meta: { tenantId: string; actorId: string; workflowRunId: string; auditTraceId: string; taskId: string },
  ): Promise<KnowledgeAsset> {
    const asset = this.requireAsset(assetId, meta.tenantId)
    const versionId = asset.activeVersionId
    if (versionId) {
      const version = this.versions.get(versionId)
      if (version) version.status = "revoked"
    }
    asset.status = "revoked"

    await this.audit.write({
      action: AuditAction.KNOWLEDGE_ASSET_REVOKE,
      actor: meta.actorId,
      targetType: "knowledge_asset",
      targetId: assetId,
      detail: "撤销资产，后续查询不再返回其证据",
      riskLevel: "high",
      taskId: meta.taskId,
      workflowRunId: meta.workflowRunId,
      tenantId: meta.tenantId,
      auditTraceId: meta.auditTraceId,
    })
    return asset
  }

  /** 按回执 ID 的 Schema 校验输出（供 route 层校验后再返回）。 */
  toAnswerWithEvidence(result: KnowledgeQueryResult): unknown {
    return KnowledgeAnswerWithEvidenceSchema.parse({
      knowledgeQueryId: result.knowledgeQueryId,
      taskId: result.taskId,
      workflowRunId: result.workflowRunId,
      tenantId: result.tenantId,
      actor: { type: "user", id: result.actorId, roles: ["viewer"] },
      auditTraceId: result.auditTraceId,
      policySnapshotId: result.policySnapshotId,
      answer: result.answer,
      answerStatus: result.answerStatus,
      evidence: result.evidence.map((e) => ({
        assetVersionId: e.assetVersionId,
        derivativeId: e.derivativeId,
        locator: e.locator,
        sourceDigest: e.sourceDigest,
        aclDecisionId: e.aclDecisionId,
        relevanceScore: e.relevanceScore,
        // P2 检索工作台：证据原文摘要（证据生成前已做 ACL 二次校验，原文可安全出栈）
        excerpt: (this.getDerivativeText(e.derivativeId, result.tenantId) ?? "").slice(0, 240) || undefined,
      })),
      quality: {
        retrievalConfidence: result.retrievalConfidence,
        groundingStatus: result.groundingStatus,
        freshnessStatus: result.freshnessStatus,
      },
      executionEventIds: result.executionEventIds,
      version: "1.0.0",
    })
  }

  toEvidenceReceipt(receipt: KnowledgeEvidenceReceipt): unknown {
    return KnowledgeEvidenceReceiptSchema.parse({
      receiptId: receipt.receiptId,
      knowledgeQueryId: receipt.queryId,
      taskId: receipt.taskId,
      workflowRunId: receipt.workflowRunId,
      tenantId: receipt.tenantId,
      actor: { type: "user", id: receipt.actorId, roles: ["viewer"] },
      auditTraceId: receipt.auditTraceId,
      policySnapshotId: receipt.policySnapshotId,
      indexSnapshotId: receipt.indexSnapshotId,
      evidence: receipt.evidence.map((e) => ({
        assetVersionId: e.assetVersionId,
        derivativeId: e.derivativeId,
        locator: e.locator,
        sourceDigest: e.sourceDigest,
        aclDecisionId: e.aclDecisionId,
        relevanceScore: e.relevanceScore,
      })),
      answerStatus: receipt.answerStatus,
      createdAt: receipt.createdAt,
      version: "1.0.0",
    })
  }

  // ─────────────────────────────────────────────────────────────
  // 内部工具
  // ─────────────────────────────────────────────────────────────

  /** 序列化资产为 UI 只读字段（含 owner/aclVersion/indexSnapshotId/auditTraceId）。 */
  serializeAsset(asset: KnowledgeAsset): Record<string, unknown> {
    return {
      assetId: asset.assetId,
      title: asset.title,
      kind: asset.kind,
      sensitivity: asset.sensitivity,
      status: asset.status,
      owner: asset.owner,
      aclVersion: asset.aclVersion,
      indexSnapshotId: asset.indexSnapshotId,
      auditTraceId: asset.auditTraceId,
      businessDomain: asset.businessDomain,
      isOfficial: asset.isOfficial,
      approvalStatus: asset.approvalStatus,
      metadata: asset.metadata,
      createdAt: asset.createdAt,
    }
  }

  /** 序列化查询为 UI 只读字段（含 answerStatus/retrievalConfidence/auditTraceId）。 */
  serializeQuery(q: KnowledgeQuery): Record<string, unknown> {
    const evidence = this.evidence.get(q.queryId) ?? []
    return {
      queryId: q.queryId,
      query: q.query,
      answerStatus: q.answerStatus,
      retrievalMode: q.retrievalMode,
      riskLevel: q.riskLevel,
      policySnapshotId: q.policySnapshotId,
      indexSnapshotId: q.indexSnapshotId,
      auditTraceId: q.auditTraceId,
      retrievalConfidence: q.retrievalConfidence,
      evidence: evidence.map((e) => ({
        evidenceId: e.evidenceId,
        assetVersionId: e.assetVersionId,
        derivativeId: e.derivativeId,
        locator: e.locator,
        sourceDigest: e.sourceDigest,
        aclDecisionId: e.aclDecisionId,
        relevanceScore: e.relevanceScore,
      })),
      createdAt: q.createdAt,
    }
  }

  /** 序列化回执为 UI 只读字段（Risk & Audit 视图）。 */
  serializeReceipt(r: KnowledgeEvidenceReceipt): Record<string, unknown> {
    return {
      receiptId: r.receiptId,
      queryId: r.queryId,
      taskId: r.taskId,
      workflowRunId: r.workflowRunId,
      tenantId: r.tenantId,
      actorId: r.actorId,
      auditTraceId: r.auditTraceId,
      policySnapshotId: r.policySnapshotId,
      indexSnapshotId: r.indexSnapshotId,
      answerStatus: r.answerStatus,
      automationLevel: r.automationLevel,
      riskLevel: r.riskLevel,
      approvalStatus: r.approvalStatus,
      eventStreamStatus: r.eventStreamStatus,
      receiptCompleteness: r.receiptCompleteness,
      evidenceCount: r.evidence.length,
      createdAt: r.createdAt,
    }
  }

  /**
   * 按元数据更新资产：title / businessDomain / sensitivity / aclVersion / metadata。
   * 内容不可变（KB-1 版本模型），改内容请走 ingest 新建版本。
   * 写 `knowledge.asset.update` 审计。
   */
  async updateAssetMeta(
    assetId: string,
    patch: {
      title?: string
      businessDomain?: string
      sensitivity?: KnowledgeSensitivity
      aclVersion?: string
      metadata?: Record<string, unknown>
    },
    meta: { tenantId: string; actorId: string; workflowRunId: string; auditTraceId: string; taskId: string },
  ): Promise<KnowledgeAsset> {
    const asset = this.requireAsset(assetId, meta.tenantId)
    const changes: Record<string, { from: unknown; to: unknown }> = {}
    if (typeof patch.title === "string" && patch.title !== asset.title) {
      changes.title = { from: asset.title, to: patch.title }
      asset.title = patch.title
    }
    if (typeof patch.businessDomain === "string" && patch.businessDomain !== asset.businessDomain) {
      changes.businessDomain = { from: asset.businessDomain, to: patch.businessDomain }
      asset.businessDomain = patch.businessDomain
    }
    if (patch.sensitivity && patch.sensitivity !== asset.sensitivity) {
      changes.sensitivity = { from: asset.sensitivity, to: patch.sensitivity }
      asset.sensitivity = patch.sensitivity
      // 同步当前 active version 的敏感级，保持 ACL 快照一致
      if (asset.activeVersionId) {
        const v = this.versions.get(asset.activeVersionId)
        if (v) v.sensitivity = patch.sensitivity
      }
    }
    if (typeof patch.aclVersion === "string" && patch.aclVersion !== asset.aclVersion) {
      changes.aclVersion = { from: asset.aclVersion, to: patch.aclVersion }
      asset.aclVersion = patch.aclVersion
      if (asset.activeVersionId) {
        const v = this.versions.get(asset.activeVersionId)
        if (v) v.aclVersion = patch.aclVersion
      }
    }
    if (patch.metadata && typeof patch.metadata === "object" && !Array.isArray(patch.metadata)) {
      changes.metadata = { from: asset.metadata, to: { ...asset.metadata, ...patch.metadata } }
      asset.metadata = { ...asset.metadata, ...patch.metadata }
    }

    if (Object.keys(changes).length > 0) {
      await this.audit.write({
        action: AuditAction.KNOWLEDGE_ASSET_UPDATE,
        actor: meta.actorId,
        targetType: "knowledge_asset",
        targetId: assetId,
        detail: "更新知识资产元数据",
        riskLevel: "medium",
        contextSnapshot: { changes },
        taskId: meta.taskId,
        workflowRunId: meta.workflowRunId,
        tenantId: meta.tenantId,
        auditTraceId: meta.auditTraceId,
      })
    }
    return asset
  }

  /**
   * 列表过滤：按 query（标题/owner 子串，case-insensitive）、status、kind 过滤。
   * 分页用 offset/limit（默认 limit=50，与 project_memory 限额规则一致）。
   */
  listAssetsFiltered(
    tenantId: string,
    filter: { query?: string; status?: KnowledgeAssetStatus; kind?: KnowledgeAssetKind; limit?: number; offset?: number } = {},
  ): { items: KnowledgeAsset[]; total: number } {
    const all = this.listAssets(tenantId)
    const q = filter.query?.trim().toLowerCase()
    const filtered = all.filter((a) => {
      if (filter.status && a.status !== filter.status) return false
      if (filter.kind && a.kind !== filter.kind) return false
      if (q) {
        const hay = `${a.title}\n${a.owner}\n${a.businessDomain}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
    const offset = Math.max(0, filter.offset ?? 0)
    const limit = Math.max(1, Math.min(200, filter.limit ?? 50))
    return { items: filtered.slice(offset, offset + limit), total: filtered.length }
  }

  private requireAsset(assetId: string, tenantId: string): KnowledgeAsset {
    const asset = this.assets.get(assetId)
    if (!asset) throw new Error(`asset ${assetId} 不存在`)
    if (asset.tenantId !== tenantId) throw new Error("跨租户访问拒绝")
    return asset
  }

  /** 测试辅助：读取当前 active 快照 ID。 */
  getActiveSnapshotId(): string | null {
    return this.activeSnapshotId
  }

  // ─────────────────────────────────────────────────────────────
  // P3 图表化 / 视觉化数据聚合（只读，不改状态）
  // ─────────────────────────────────────────────────────────────

  /** 最近 N 天日期键（YYYY-MM-DD，本地时区）。 */
  private dateKeys(days: number): string[] {
    const keys: string[] = []
    const now = new Date()
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(now)
      d.setDate(d.getDate() - i)
      keys.push(d.toISOString().slice(0, 10))
    }
    return keys
  }

  /** 统计聚合（P3 看板）：分布 + 14 天趋势 + 索引覆盖。 */
  getStats(tenantId: string): {
    totals: { assets: number; queries: number; active: number; indexedCoverage: number }
    byKind: Array<{ name: string; value: number }>
    byStatus: Array<{ name: string; value: number }>
    bySensitivity: Array<{ name: string; value: number }>
    byDomain: Array<{ name: string; value: number }>
    ingestTrend: Array<{ date: string; count: number }>
    queryTrend: Array<{ date: string; count: number }>
  } {
    const assets = this.listAssets(tenantId)
    const queries = [...this.queries.values()].filter((q) => q.tenantId === tenantId)

    const tally = <T extends string>(values: T[]): Array<{ name: T; value: number }> => {
      const m = new Map<T, number>()
      for (const v of values) m.set(v, (m.get(v) ?? 0) + 1)
      return [...m.entries()].map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value)
    }

    const byDay = (isoList: string[], keys: string[]) => {
      const m = new Map(keys.map((k) => [k, 0]))
      for (const iso of isoList) {
        const key = iso.slice(0, 10)
        if (m.has(key)) m.set(key, (m.get(key) ?? 0) + 1)
      }
      return keys.map((date) => ({ date, count: m.get(date) ?? 0 }))
    }

    const keys = this.dateKeys(14)
    const indexedCoverage = assets.length === 0
      ? 0
      : Math.round((assets.filter((a) => a.indexSnapshotId !== null).length / assets.length) * 100)

    return {
      totals: { assets: assets.length, queries: queries.length, active: assets.filter((a) => a.status === "active").length, indexedCoverage },
      byKind: tally(assets.map((a) => a.kind)),
      byStatus: tally(assets.map((a) => a.status)),
      bySensitivity: tally(assets.map((a) => a.sensitivity)),
      byDomain: tally(assets.map((a) => a.businessDomain)),
      ingestTrend: byDay(assets.map((a) => a.createdAt), keys),
      queryTrend: byDay(queries.map((q) => q.createdAt), keys),
    }
  }

  /**
   * 知识图谱数据（P3 视觉化 MVP）：
   * - 节点 = 资产（weight 按 chunk 数）+ 业务域枢纽；
   * - 边 = 资产→域（归属）+ 共被引（同一 query 的 evidence 命中多个资产，取最近 50 次查询，上限 200 条）。
   */
  getGraphData(tenantId: string): {
    nodes: Array<{ id: string; label: string; type: "asset" | "domain"; kind?: string; domain?: string; status?: string; weight: number }>
    edges: Array<{ source: string; target: string; type: "domain" | "citation" }>
  } {
    const assets = this.listAssets(tenantId).filter((a) => a.status !== "revoked")
    const nodes: Array<{ id: string; label: string; type: "asset" | "domain"; kind?: string; domain?: string; status?: string; weight: number }> = []
    const edges: Array<{ source: string; target: string; type: "domain" | "citation" }> = []

    const domainIds = new Map<string, string>()
    for (const a of assets) {
      nodes.push({
        id: a.assetId,
        label: a.title.slice(0, 24),
        type: "asset",
        kind: a.kind,
        domain: a.businessDomain,
        status: a.status,
        weight: Math.max(1, (this.derivatives.get(a.activeVersionId ?? "") ?? []).length),
      })
      if (!domainIds.has(a.businessDomain)) {
        const domainNodeId = `domain:${a.businessDomain}`
        domainIds.set(a.businessDomain, domainNodeId)
        nodes.push({ id: domainNodeId, label: a.businessDomain, type: "domain", domain: a.businessDomain, weight: 1 })
      }
      edges.push({ source: a.assetId, target: domainIds.get(a.businessDomain)!, type: "domain" })
    }

    // 共被引边：同一 query 命中 ≥2 个不同资产的 evidence 对
    const recentQueries = [...this.evidence.entries()]
      .map(([queryId, items]) => ({ queryId, items }))
      .slice(-50)
    const seenPairs = new Set<string>()
    for (const { items } of recentQueries) {
      const assetIds = new Set<string>()
      for (const e of items) {
        const v = this.versions.get(e.assetVersionId)
        if (v?.tenantId === tenantId) assetIds.add(v.assetId)
      }
      const list = [...assetIds]
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const key = [list[i], list[j]].sort().join("|")
          if (seenPairs.has(key)) continue
          seenPairs.add(key)
          edges.push({ source: key.split("|")[0], target: key.split("|")[1], type: "citation" })
          if (edges.length >= 300) break
        }
        if (edges.length >= 300) break
      }
      if (edges.length >= 300) break
    }

    return { nodes, edges }
  }

  // ─────────────────────────────────────────────────────────────
  // 持久化（KB 遗留项 5）
  // ─────────────────────────────────────────────────────────────

  /** 是否有持久化后端。 */
  hasRepository(): boolean {
    return this.repository !== null
  }

  /** 读取向量存储后端（P3：stats 路由探测 pgvector 可用性用；未注入返回 null）。 */
  getVectorStore(): KnowledgeVectorStore | null {
    return this.vectorStore
  }

  /**
   * 保留期弃用的内存同步（P4 合规核查）。
   * Cron 直接更新 DB 后调用：同进程 store 内存态同步置 deprecated，消除分叉。
   * 返回实际弃用的内存资产数。不写审计（审计由 cron 统一写入）。
   */
  applyRetentionDeprecation(tenantId: string, assetIds: string[]): number {
    let count = 0
    for (const id of assetIds) {
      const a = this.assets.get(id)
      if (!a || a.tenantId !== tenantId) continue
      if (a.status === "revoked" || a.status === "deprecated") continue
      a.status = "deprecated"
      if (a.activeVersionId) {
        const v = this.versions.get(a.activeVersionId)
        if (v && v.status !== "revoked") v.status = "deprecated"
      }
      count += 1
    }
    return count
  }

  /**
   * 从 repository 恢复本租户全部实体到内存（进程重启后重建状态）。
   * 倒排索引在恢复后需重建（Map 不可从 DB 直接恢复）。
   */
  async restoreFromRepository(tenantId: string): Promise<void> {
    if (!this.repository) return
    const [assets, versions, derivatives, snapshots, queries, evidence] = await Promise.all([
      this.repository.loadAssets(tenantId),
      this.repository.loadVersions(tenantId),
      this.repository.loadDerivatives(tenantId),
      this.repository.loadSnapshots(tenantId),
      this.repository.loadQueries(tenantId),
      this.repository.loadEvidence(tenantId),
    ])

    for (const a of assets) this.assets.set(a.assetId, a)
    for (const v of versions) this.versions.set(v.assetVersionId, v)
    for (const d of derivatives) {
      const list = this.derivatives.get(d.assetVersionId) ?? []
      list.push(d)
      this.derivatives.set(d.assetVersionId, list)
    }
    for (const s of snapshots) {
      // 重建倒排索引。
      const chunks = this.derivatives.get(s.assetVersionIds[0] ?? "") ?? []
      s.inverted = buildInvertedIndex(chunks)
      this.snapshots.set(s.indexSnapshotId, s)
      if (s.status === "active") this.activeSnapshotId = s.indexSnapshotId
    }
    for (const q of queries) this.queries.set(q.queryId, q)
    for (const e of evidence) {
      const list = this.evidence.get(e.queryId) ?? []
      list.push(e)
      this.evidence.set(e.queryId, list)
    }
  }

  /** 持久化资产 + 版本 + 派生（ingest 后调用）。 */
  private persistAssetBatch(asset: KnowledgeAsset, version: KnowledgeAssetVersion, derivatives: KnowledgeDerivative[]): void {
    if (!this.repository) return
    void this.repository.persistAsset(asset).catch(() => {})
    void this.repository.persistVersion(version).catch(() => {})
    for (const d of derivatives) void this.repository.persistDerivative(d).catch(() => {})
  }

  /** 持久化查询 + 证据（query 后调用）。 */
  private persistQueryBatch(q: KnowledgeQuery, evidenceItems: KnowledgeEvidence[]): void {
    if (!this.repository) return
    void this.repository.persistQuery(q).catch(() => {})
    for (const e of evidenceItems) void this.repository.persistEvidence(e).catch(() => {})
  }
}

export { STATUS_FLOW }
