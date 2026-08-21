/**
 * KnowledgeRepository —— 企业知识库 Prisma 持久化层（KB 遗留项 5）
 *
 * 把 KnowledgeAssetStore 的内存实体持久化到 PostgreSQL。store 通过可选 DI 注入
 * 本 repository，内存实现保持默认（零 Prisma 依赖），持久化作为可插拔后端。
 *
 * 三域归属：Governance（数据持久化）+ Industry Pack Layer（知识实体）。
 *
 * 设计约束：
 * - 不反向依赖 store；只接收 store 内部实体类型，做 Prisma 字段映射。
 * - principals / riskFlags / locator / assetVersionIds 为 Json 列，对象直接序列化。
 * - createdAt 在 DB 为 DateTime，内存为 ISO 字符串；边界处做转换。
 */
import type { PrismaClient } from "@/generated/prisma-v3/client"
import type {
  KnowledgeAsset,
  KnowledgeAssetVersion,
  KnowledgeDerivative,
  KnowledgeIndexSnapshot,
  KnowledgeQuery,
  KnowledgeEvidence,
} from "./types"

export interface KnowledgeRepositoryDeps {
  prisma: PrismaClient
}

export class KnowledgeRepository {
  private readonly prisma: PrismaClient

  constructor(deps: KnowledgeRepositoryDeps) {
    this.prisma = deps.prisma
  }

  // ─────────────────────────────────────────────────────────────
  // 持久化（写）
  // ─────────────────────────────────────────────────────────────

  async persistAsset(asset: KnowledgeAsset): Promise<void> {
    await this.prisma.knowledgeAsset.upsert({
      where: { assetId: asset.assetId },
      create: {
        assetId: asset.assetId,
        tenantId: asset.tenantId,
        kind: asset.kind,
        title: asset.title,
        businessDomain: asset.businessDomain,
        sensitivity: asset.sensitivity,
        retentionPolicyId: asset.retentionPolicyId,
        status: asset.status,
        activeVersionId: asset.activeVersionId,
        owner: asset.owner,
        aclVersion: asset.aclVersion,
        indexSnapshotId: asset.indexSnapshotId,
        auditTraceId: asset.auditTraceId,
        isOfficial: asset.isOfficial,
        approvalStatus: asset.approvalStatus,
        metadata: asset.metadata as object,
        createdAt: new Date(asset.createdAt),
      },
      update: {
        status: asset.status,
        activeVersionId: asset.activeVersionId,
        indexSnapshotId: asset.indexSnapshotId,
        isOfficial: asset.isOfficial,
        approvalStatus: asset.approvalStatus,
        metadata: asset.metadata as object,
      },
    })
  }

  async persistVersion(version: KnowledgeAssetVersion): Promise<void> {
    await this.prisma.knowledgeAssetVersion.upsert({
      where: { assetVersionId: version.assetVersionId },
      create: {
        assetVersionId: version.assetVersionId,
        assetId: version.assetId,
        tenantId: version.tenantId,
        contentDigest: version.contentDigest,
        mimeType: version.mimeType,
        source: version.source,
        sourceRef: version.sourceRef ?? null,
        content: version.content,
        aclVersion: version.aclVersion,
        principals: version.principals,
        sensitivity: version.sensitivity,
        scanProfile: version.scanProfile,
        riskFlags: version.riskFlags,
        status: version.status,
        createdAt: new Date(version.createdAt),
      },
      update: {
        status: version.status,
      },
    })
  }

  async persistDerivative(d: KnowledgeDerivative): Promise<void> {
    await this.prisma.knowledgeDerivative.upsert({
      where: { derivativeId: d.derivativeId },
      create: {
        derivativeId: d.derivativeId,
        assetVersionId: d.assetVersionId,
        tenantId: d.tenantId,
        kind: d.kind,
        index: d.index,
        text: d.text,
        aclVersion: d.aclVersion,
        principals: d.principals,
        sensitivity: d.sensitivity,
        sourceDigest: d.sourceDigest,
        locator: d.locator as unknown as object,
      },
      update: {},
    })
  }

  async persistSnapshot(s: KnowledgeIndexSnapshot): Promise<void> {
    await this.prisma.knowledgeIndexSnapshot.upsert({
      where: { indexSnapshotId: s.indexSnapshotId },
      create: {
        indexSnapshotId: s.indexSnapshotId,
        tenantId: s.tenantId,
        status: s.status,
        assetVersionIds: s.assetVersionIds,
        embeddingModelVersion: s.embeddingModelVersion,
        chunkingPolicyVersion: s.chunkingPolicyVersion,
        rankingPolicyVersion: s.rankingPolicyVersion,
        evaluationReportId: s.evaluationReportId,
        approvalId: s.approvalId,
        builtAt: new Date(s.builtAt),
      },
      update: {
        status: s.status,
        evaluationReportId: s.evaluationReportId,
        approvalId: s.approvalId,
      },
    })
  }

  async persistQuery(q: KnowledgeQuery): Promise<void> {
    await this.prisma.knowledgeQuery.upsert({
      where: { queryId: q.queryId },
      create: {
        queryId: q.queryId,
        tenantId: q.tenantId,
        actorId: q.actorId,
        query: q.query,
        retrievalMode: q.retrievalMode,
        riskLevel: q.riskLevel,
        policySnapshotId: q.policySnapshotId,
        indexSnapshotId: q.indexSnapshotId,
        answerStatus: q.answerStatus,
        auditTraceId: q.auditTraceId,
        retrievalConfidence: q.retrievalConfidence,
        createdAt: new Date(q.createdAt),
      },
      update: {},
    })
  }

  async persistEvidence(e: KnowledgeEvidence): Promise<void> {
    await this.prisma.knowledgeEvidence.upsert({
      where: { evidenceId: e.evidenceId },
      create: {
        evidenceId: e.evidenceId,
        queryId: e.queryId,
        assetVersionId: e.assetVersionId,
        derivativeId: e.derivativeId,
        locator: e.locator as unknown as object,
        sourceDigest: e.sourceDigest,
        aclDecisionId: e.aclDecisionId,
        relevanceScore: e.relevanceScore,
      },
      update: {},
    })
  }

  /**
   * 持久化索引快照（promote/rollback 后调用，保证重启后 active 状态可恢复）。
   * 写入路径此前缺失：loadSnapshots 有读无写，导致 promote 仅内存生效。
   */
  async persistSnapshot(s: KnowledgeIndexSnapshot): Promise<void> {
    await this.prisma.knowledgeIndexSnapshot.upsert({
      where: { indexSnapshotId: s.indexSnapshotId },
      create: {
        indexSnapshotId: s.indexSnapshotId,
        tenantId: s.tenantId,
        status: s.status,
        assetVersionIds: s.assetVersionIds,
        embeddingModelVersion: s.embeddingModelVersion,
        chunkingPolicyVersion: s.chunkingPolicyVersion,
        rankingPolicyVersion: s.rankingPolicyVersion,
        evaluationReportId: s.evaluationReportId,
        approvalId: s.approvalId,
        builtAt: new Date(s.builtAt),
      },
      update: {
        status: s.status,
        evaluationReportId: s.evaluationReportId,
        approvalId: s.approvalId,
      },
    })
  }

  // ─────────────────────────────────────────────────────────────
  // 恢复（读，按租户）
  // ─────────────────────────────────────────────────────────────

  async loadAssets(tenantId: string): Promise<KnowledgeAsset[]> {
    const rows = await this.prisma.knowledgeAsset.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
    })
    return rows.map((r) => ({
      assetId: r.assetId,
      tenantId: r.tenantId,
      kind: r.kind as KnowledgeAsset["kind"],
      title: r.title,
      businessDomain: r.businessDomain,
      sensitivity: r.sensitivity as KnowledgeAsset["sensitivity"],
      retentionPolicyId: r.retentionPolicyId,
      status: r.status as KnowledgeAsset["status"],
      activeVersionId: r.activeVersionId,
      owner: r.owner,
      aclVersion: r.aclVersion,
      indexSnapshotId: r.indexSnapshotId,
      auditTraceId: r.auditTraceId,
      isOfficial: r.isOfficial,
      approvalStatus: r.approvalStatus as KnowledgeAsset["approvalStatus"],
      metadata: (r.metadata as Record<string, unknown>) ?? {},
      createdAt: r.createdAt.toISOString(),
    }))
  }

  async loadVersions(tenantId: string): Promise<KnowledgeAssetVersion[]> {
    const rows = await this.prisma.knowledgeAssetVersion.findMany({ where: { tenantId } })
    return rows.map((r) => ({
      assetVersionId: r.assetVersionId,
      assetId: r.assetId,
      tenantId: r.tenantId,
      contentDigest: r.contentDigest,
      mimeType: r.mimeType,
      source: r.source as KnowledgeAssetVersion["source"],
      sourceRef: r.sourceRef ?? undefined,
      content: r.content,
      aclVersion: r.aclVersion,
      principals: r.principals as string[],
      sensitivity: r.sensitivity as KnowledgeAssetVersion["sensitivity"],
      scanProfile: r.scanProfile as KnowledgeAssetVersion["scanProfile"],
      riskFlags: r.riskFlags as string[],
      status: r.status as KnowledgeAssetVersion["status"],
      createdAt: r.createdAt.toISOString(),
    }))
  }

  async loadDerivatives(tenantId: string): Promise<KnowledgeDerivative[]> {
    const rows = await this.prisma.knowledgeDerivative.findMany({ where: { tenantId } })
    return rows.map((r) => ({
      derivativeId: r.derivativeId,
      assetVersionId: r.assetVersionId,
      tenantId: r.tenantId,
      kind: r.kind as KnowledgeDerivative["kind"],
      index: r.index,
      text: r.text,
      aclVersion: r.aclVersion,
      principals: r.principals as string[],
      sensitivity: r.sensitivity as KnowledgeDerivative["sensitivity"],
      sourceDigest: r.sourceDigest,
      locator: r.locator as unknown as KnowledgeDerivative["locator"],
    }))
  }

  async loadSnapshots(tenantId: string): Promise<KnowledgeIndexSnapshot[]> {
    const rows = await this.prisma.knowledgeIndexSnapshot.findMany({ where: { tenantId } })
    return rows.map((r) => ({
      indexSnapshotId: r.indexSnapshotId,
      tenantId: r.tenantId,
      status: r.status as KnowledgeIndexSnapshot["status"],
      assetVersionIds: r.assetVersionIds as string[],
      inverted: new Map<string, Set<string>>(), // 倒排索引在加载后重建（不可从 DB 直接恢复 Map）
      embeddingModelVersion: r.embeddingModelVersion,
      chunkingPolicyVersion: r.chunkingPolicyVersion,
      rankingPolicyVersion: r.rankingPolicyVersion,
      evaluationReportId: r.evaluationReportId,
      approvalId: r.approvalId,
      builtAt: r.builtAt.toISOString(),
    }))
  }

  async loadQueries(tenantId: string): Promise<KnowledgeQuery[]> {
    const rows = await this.prisma.knowledgeQuery.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
    })
    return rows.map((r) => ({
      queryId: r.queryId,
      tenantId: r.tenantId,
      actorId: r.actorId,
      query: r.query,
      retrievalMode: r.retrievalMode as KnowledgeQuery["retrievalMode"],
      riskLevel: r.riskLevel,
      policySnapshotId: r.policySnapshotId,
      indexSnapshotId: r.indexSnapshotId,
      answerStatus: r.answerStatus as KnowledgeQuery["answerStatus"],
      auditTraceId: r.auditTraceId,
      retrievalConfidence: r.retrievalConfidence,
      createdAt: r.createdAt.toISOString(),
    }))
  }

  async loadEvidence(tenantId: string): Promise<KnowledgeEvidence[]> {
    // 先取本租户的 queryId 列表，再按 queryId 查 evidence（无 Prisma relation）。
    const queryIds = await this.prisma.knowledgeQuery.findMany({
      where: { tenantId },
      select: { queryId: true },
    })
    const ids = queryIds.map((q) => q.queryId)
    if (ids.length === 0) return []
    const rows = await this.prisma.knowledgeEvidence.findMany({
      where: { queryId: { in: ids } },
    })
    return rows.map((r) => ({
      evidenceId: r.evidenceId,
      queryId: r.queryId,
      assetVersionId: r.assetVersionId,
      derivativeId: r.derivativeId,
      locator: r.locator as unknown as KnowledgeEvidence["locator"],
      sourceDigest: r.sourceDigest,
      aclDecisionId: r.aclDecisionId,
      relevanceScore: r.relevanceScore,
    }))
  }
}
