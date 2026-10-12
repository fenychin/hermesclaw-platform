/**
 * KnowledgeRepository 持久化映射单元测试（KB 遗留项 5）
 *
 * 不连真实 DB，用 mock prisma 对象验证 repository 的字段映射
 * （Json 序列化、DateTime ↔ ISO 转换、upsert 调用参数）。
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi } from "vitest"

import { KnowledgeRepository } from "../repository"
import type {
  KnowledgeAsset,
  KnowledgeAssetVersion,
  KnowledgeDerivative,
  KnowledgeIndexSnapshot,
  KnowledgeQuery,
  KnowledgeEvidence,
} from "../types"

/** 构造最小 mock prisma client。 */
function makeMockPrisma() {
  const upsert = vi.fn().mockResolvedValue({})
  const findMany = vi.fn().mockResolvedValue([])
  const prisma = {
    knowledgeAsset: { upsert, findMany },
    knowledgeAssetVersion: { upsert, findMany },
    knowledgeDerivative: { upsert, findMany },
    knowledgeIndexSnapshot: { upsert, findMany },
    knowledgeQuery: { upsert, findMany },
    knowledgeEvidence: { upsert, findMany },
  }
  return { prisma, upsert, findMany }
}

const asset: KnowledgeAsset = {
  assetId: "asset-1",
  tenantId: "tenant-a",
  kind: "document",
  title: "产品手册",
  businessDomain: "product",
  sensitivity: "internal",
  retentionPolicyId: "rp-1",
  status: "active",
  activeVersionId: "av-1",
  owner: "alice",
  aclVersion: "1.0.0",
  indexSnapshotId: "snap-1",
  auditTraceId: "trace-1",
  isOfficial: false,
  approvalStatus: "not_required",
  createdAt: "2026-08-15T00:00:00.000Z",
}

const version: KnowledgeAssetVersion = {
  assetVersionId: "av-1",
  assetId: "asset-1",
  tenantId: "tenant-a",
  contentDigest: "sha256:abc",
  mimeType: "text/plain",
  source: "upload",
  content: "内容",
  aclVersion: "1.0.0",
  principals: ["alice", "bob"],
  sensitivity: "internal",
  scanProfile: "standard",
  riskFlags: [],
  status: "active",
  createdAt: "2026-08-15T00:00:00.000Z",
}

const derivative: KnowledgeDerivative = {
  derivativeId: "d-1",
  assetVersionId: "av-1",
  tenantId: "tenant-a",
  kind: "chunk",
  index: 1,
  text: "段落",
  aclVersion: "1.0.0",
  principals: ["alice"],
  sensitivity: "internal",
  sourceDigest: "sha256:abc",
  locator: { type: "paragraph", paragraph: "1" },
}

const snapshot: KnowledgeIndexSnapshot = {
  indexSnapshotId: "snap-1",
  tenantId: "tenant-a",
  status: "active",
  assetVersionIds: ["av-1"],
  inverted: new Map(),
  embeddingModelVersion: "v1",
  chunkingPolicyVersion: "v1",
  rankingPolicyVersion: "v1",
  evaluationReportId: "eval-1",
  approvalId: "approval-1",
  builtAt: "2026-08-15T00:00:00.000Z",
}

const query: KnowledgeQuery = {
  queryId: "q-1",
  tenantId: "tenant-a",
  actorId: "alice",
  query: "主 CTA 颜色",
  retrievalMode: "hybrid",
  riskLevel: "low",
  policySnapshotId: "policy-1",
  indexSnapshotId: "snap-1",
  answerStatus: "grounded",
  auditTraceId: "trace-1",
  retrievalConfidence: 0.8,
  createdAt: "2026-08-15T00:00:00.000Z",
}

const evidence: KnowledgeEvidence = {
  evidenceId: "ev-1",
  queryId: "q-1",
  assetVersionId: "av-1",
  derivativeId: "d-1",
  locator: { type: "paragraph", paragraph: "1" },
  sourceDigest: "sha256:abc",
  aclDecisionId: "acl-1",
  relevanceScore: 0.9,
}

describe("KnowledgeRepository 持久化映射", () => {
  it("persistAsset 正确映射字段（含 isOfficial/approvalStatus）", async () => {
    const { prisma, upsert } = makeMockPrisma()
    const repo = new KnowledgeRepository({ prisma: prisma as any })
    await repo.persistAsset(asset)

    expect(upsert).toHaveBeenCalled()
    const call = upsert.mock.calls[0][0]
    expect(call.where).toEqual({ assetId: "asset-1" })
    expect(call.create.assetId).toBe("asset-1")
    expect(call.create.tenantId).toBe("tenant-a")
    expect(call.create.isOfficial).toBe(false)
    expect(call.create.approvalStatus).toBe("not_required")
    expect(call.create.createdAt).toBeInstanceOf(Date)
  })

  it("persistVersion 序列化 principals/riskFlags 为数组", async () => {
    const { prisma, upsert } = makeMockPrisma()
    const repo = new KnowledgeRepository({ prisma: prisma as any })
    await repo.persistVersion(version)

    const call = upsert.mock.calls[0][0]
    expect(call.create.principals).toEqual(["alice", "bob"])
    expect(call.create.riskFlags).toEqual([])
  })

  it("persistDerivative 序列化 locator", async () => {
    const { prisma, upsert } = makeMockPrisma()
    const repo = new KnowledgeRepository({ prisma: prisma as any })
    await repo.persistDerivative(derivative)

    const call = upsert.mock.calls[0][0]
    expect(call.create.locator).toEqual({ type: "paragraph", paragraph: "1" })
  })

  it("persistSnapshot 序列化 assetVersionIds", async () => {
    const { prisma, upsert } = makeMockPrisma()
    const repo = new KnowledgeRepository({ prisma: prisma as any })
    await repo.persistSnapshot(snapshot)

    const call = upsert.mock.calls[0][0]
    expect(call.create.assetVersionIds).toEqual(["av-1"])
  })

  it("loadAssets 反序列化 DateTime → ISO 字符串", async () => {
    const { prisma, findMany } = makeMockPrisma()
    findMany.mockResolvedValue([
      {
        assetId: "asset-1", tenantId: "tenant-a", kind: "document", title: "x",
        businessDomain: "product", sensitivity: "internal", retentionPolicyId: "rp-1",
        status: "active", activeVersionId: "av-1", owner: "alice", aclVersion: "1.0.0",
        indexSnapshotId: "snap-1", auditTraceId: "trace-1", isOfficial: false,
        approvalStatus: "not_required", createdAt: new Date("2026-08-15T00:00:00.000Z"),
      },
    ])
    const repo = new KnowledgeRepository({ prisma: prisma as any })
    const assets = await repo.loadAssets("tenant-a")

    expect(assets[0].createdAt).toBe("2026-08-15T00:00:00.000Z")
    expect(assets[0].assetId).toBe("asset-1")
  })

  it("persistQuery + persistEvidence 正确映射", async () => {
    const { prisma, upsert } = makeMockPrisma()
    const repo = new KnowledgeRepository({ prisma: prisma as any })
    await repo.persistQuery(query)
    await repo.persistEvidence(evidence)

    expect(upsert).toHaveBeenCalledTimes(2)
  })
})

describe("KnowledgeAssetStore.restoreFromRepository 恢复逻辑", () => {
  it("从 mock repository 恢复实体到内存（含 active 快照）", async () => {
    const { KnowledgeAssetStore } = await import("../store")
    const mockRepo = {
      loadAssets: vi.fn().mockResolvedValue([asset]),
      loadVersions: vi.fn().mockResolvedValue([version]),
      loadDerivatives: vi.fn().mockResolvedValue([derivative]),
      loadSnapshots: vi.fn().mockResolvedValue([snapshot]),
      loadQueries: vi.fn().mockResolvedValue([query]),
      loadEvidence: vi.fn().mockResolvedValue([evidence]),
    }
    const store = new KnowledgeAssetStore({ repository: mockRepo as any })
    await store.restoreFromRepository("tenant-a")

    expect(store.hasRepository()).toBe(true)
    expect(store.getActiveSnapshotId()).toBe("snap-1")
    const assets = store.listAssets("tenant-a")
    expect(assets.length).toBe(1)
    expect(assets[0].assetId).toBe("asset-1")
  })

  it("无 repository 时 restoreFromRepository 是 no-op", async () => {
    const { KnowledgeAssetStore } = await import("../store")
    const store = new KnowledgeAssetStore({})
    await store.restoreFromRepository("tenant-a")
    expect(store.hasRepository()).toBe(false)
    expect(store.listAssets("tenant-a")).toHaveLength(0)
  })
})
