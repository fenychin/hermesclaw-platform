/**
 * P1 向量化基建单测：embedding-provider + vector-store + store 管线接入
 *
 * 覆盖红线：
 * 1. 降级路径：无 Key / API 失败 → mode=fallback（hash stub），永不 throw；
 * 2. 真实模式：mock fetch 成功 → mode=real + zai 模型版本 + 维度校验；
 * 3. store.index：real 模式写向量（整版本替换）、fallback 模式不写库；
 * 4. store.query：仅当库内向量模型版本与查询嵌入一致才启用向量路（防跨模型混算）；
 * 5. hybridRetrieve：realVectorScores 注入时不再计算 hash 余弦；
 * 6. 审计枚举收口：store 产出的 knowledge.* 审计动作与 AuditAction 枚举字面量一致。
 */
import { describe, it, expect, vi } from "vitest"

import { EmbeddingProvider, REAL_EMBEDDING_MODEL_VERSION, REAL_EMBEDDING_DIM } from "../embedding-provider"
import { hybridRetrieve } from "../retrieval"
import { KnowledgeAssetStore } from "../store"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import type { KnowledgeAuditEvent } from "../types"
import type { KnowledgeDerivative, KnowledgeIndexSnapshot } from "../types"

// ─── 工具 ───────────────────────────────────────────────────────────────

function seqId(prefix: string) {
  let n = 0
  return { next() { n += 1; return `${prefix}-${n}` } }
}

function collectAudit() {
  const events: KnowledgeAuditEvent[] = []
  return { events, sink: { write(e: KnowledgeAuditEvent) { events.push(e) } } }
}

function makeIngest(overrides: Record<string, unknown> = {}) {
  return {
    taskId: "task-1",
    workflowRunId: "wf-1",
    tenantId: "tenant-a",
    actor: { type: "user", id: "alice", roles: ["viewer"] } as const,
    auditTraceId: "trace-1",
    asset: {
      kind: "document",
      source: "upload" as const,
      contentDigest: "sha256:aaa",
      mimeType: "text/plain",
      title: "产品手册",
      businessDomain: "product",
      sensitivity: "internal" as const,
      retentionPolicyId: "rp-1",
    },
    accessPolicy: { aclVersion: "1.0.0", principals: ["alice"] },
    ingestPolicy: { requestedBy: "alice", scanProfile: "standard" as const, publishMode: "approval_required" as const },
    content: "无理由退货政策适用于全部自营商品。\n\n退货时效为签收后三十天内。",
    ...overrides,
  }
}

function makeQuery(overrides: Record<string, unknown> = {}) {
  return {
    taskId: "task-q",
    workflowRunId: "wf-q",
    tenantId: "tenant-a",
    actor: { type: "user", id: "alice", roles: ["viewer"] } as const,
    auditTraceId: "trace-q",
    policySnapshotId: "policy-1",
    query: "退货政策",
    purpose: "planning_evidence" as const,
    retrievalMode: "hybrid" as const,
    evidenceRequirement: { minCitations: 1, freshnessPolicy: "any" as const, allowUnverifiedSources: false as const },
    governance: { riskLevel: "low" as const, approvalStatus: "not_required" as const },
    ...overrides,
  }
}

/** 可控 fake：记录调用并返回预设命中。 */
function makeFakeVectorStore(opts: { fail?: boolean; hasVectors?: boolean; hits?: Array<{ derivativeId: string; score: number }> } = {}) {
  const calls: { replace: Array<{ assetVersionId: string; count: number; modelVersion: string }>; search: string[] } = {
    replace: [],
    search: [],
  }
  return {
    calls,
    async replaceVersionVectors(assetVersionId: string, items: Array<{ modelVersion: string }>) {
      if (opts.fail) throw new Error("db down")
      calls.replace.push({ assetVersionId, count: items.length, modelVersion: items[0]?.modelVersion ?? "" })
    },
    async hasVectorsForModel(_tenantId: string, _modelVersion: string) {
      return opts.hasVectors ?? false
    },
    async searchSimilar(params: { tenantId: string; modelVersion: string }) {
      if (opts.fail) throw new Error("search down")
      calls.search.push(params.modelVersion)
      return opts.hits ?? []
    },
  } as unknown as import("../vector-store").KnowledgeVectorStore
}

// ─── EmbeddingProvider ─────────────────────────────────────────────────

describe("EmbeddingProvider", () => {
  it("无 Key → 回落 hash stub（mode=fallback，确定性）", async () => {
    const provider = new EmbeddingProvider({ apiKey: undefined, fetchImpl: vi.fn() })
    const { vectors, modelVersion, mode } = await provider.embedBatch(["退货政策", "合同条款"])
    expect(mode).toBe("fallback")
    expect(modelVersion).not.toBe(REAL_EMBEDDING_MODEL_VERSION)
    expect(vectors).toHaveLength(2)
    // hash stub 确定性：同输入同输出
    const again = await provider.embedQuery("退货政策")
    expect(again.vectors[0]).toEqual(vectors[0])
  })

  it("Key 已配置 + API 成功 → mode=real + zai 模型版本", async () => {
    const fakeResponse = {
      ok: true,
      json: async () => ({
        data: [{ embedding: new Array(REAL_EMBEDDING_DIM).fill(0.5), index: 0 }],
      }),
    }
    const fetchImpl = vi.fn().mockResolvedValue(fakeResponse)
    const provider = new EmbeddingProvider({ apiKey: "test-real-key", fetchImpl })
    const { vectors, modelVersion, mode } = await provider.embedBatch(["退货政策"])
    expect(mode).toBe("real")
    expect(modelVersion).toBe(REAL_EMBEDDING_MODEL_VERSION)
    expect(vectors[0]).toHaveLength(REAL_EMBEDDING_DIM)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it("API 失败重试耗尽 → 回落 hash stub（不 throw）", async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error("network down"))
    const provider = new EmbeddingProvider({ apiKey: "test-real-key", fetchImpl })
    const { mode } = await provider.embedBatch(["文本"])
    expect(mode).toBe("fallback")
    // 首次 + 3 次退避重试
    expect(fetchImpl).toHaveBeenCalledTimes(4)
  })

  it("空输入零调用", async () => {
    const fetchImpl = vi.fn()
    const provider = new EmbeddingProvider({ apiKey: undefined, fetchImpl })
    const { vectors, mode } = await provider.embedBatch([])
    expect(mode).toBe("fallback")
    expect(vectors).toHaveLength(0)
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

// ─── hybridRetrieve 真实向量分注入 ─────────────────────────────────────

describe("hybridRetrieve realVectorScores", () => {
  function makeSnapshot(): KnowledgeIndexSnapshot {
    const chunks: KnowledgeDerivative[] = [
      { derivativeId: "v1-chunk-1", assetVersionId: "v1", tenantId: "t", kind: "chunk", index: 1, text: "退货政策说明", aclVersion: "1", principals: ["alice"], sensitivity: "internal", sourceDigest: "d1", locator: { type: "paragraph", paragraph: "1" } },
      { derivativeId: "v1-chunk-2", assetVersionId: "v1", tenantId: "t", kind: "chunk", index: 2, text: "付款条款约定", aclVersion: "1", principals: ["alice"], sensitivity: "internal", sourceDigest: "d2", locator: { type: "paragraph", paragraph: "2" } },
    ]
    return {
      indexSnapshotId: "snap-1",
      tenantId: "t",
      status: "active",
      assetVersionIds: ["v1"],
      inverted: new Map([
        ["退货", new Set(["v1-chunk-1"])],
        ["付款", new Set(["v1-chunk-2"])],
      ]),
      embeddingModelVersion: REAL_EMBEDDING_MODEL_VERSION,
      chunkingPolicyVersion: "test",
      rankingPolicyVersion: "test",
      builtAt: new Date().toISOString(),
      evaluationReportId: null,
      approvalId: null,
      ...({ chunks: [] } as object),
      // chunksById 由调用方传入，这里通过闭包不可行 → 直接构造
    } as KnowledgeIndexSnapshot
  }

  function makeChunksById(): Map<string, KnowledgeDerivative> {
    const chunks: KnowledgeDerivative[] = [
      { derivativeId: "v1-chunk-1", assetVersionId: "v1", tenantId: "t", kind: "chunk", index: 1, text: "退货政策说明", aclVersion: "1", principals: ["alice"], sensitivity: "internal", sourceDigest: "d1", locator: { type: "paragraph", paragraph: "1" } },
      { derivativeId: "v1-chunk-2", assetVersionId: "v1", tenantId: "t", kind: "chunk", index: 2, text: "付款条款约定", aclVersion: "1", principals: ["alice"], sensitivity: "internal", sourceDigest: "d2", locator: { type: "paragraph", paragraph: "2" } },
    ]
    return new Map(chunks.map((c) => [c.derivativeId, c]))
  }

  it("注入真实分数：向量分取自映射，语义命中（关键词零命中）也能召回", () => {
    const snapshot = makeSnapshot()
    const chunksById = makeChunksById()
    const allowed = new Set(["v1-chunk-1", "v1-chunk-2"])
    // 查询词与倒排零交集，仅真实向量命中 chunk-2
    const scores = new Map([["v1-chunk-2", 0.92]])
    const out = hybridRetrieve(snapshot, chunksById, "完全不相关的查询词", allowed, 5, scores)
    expect(out.map((c) => c.derivativeId)).toContain("v1-chunk-2")
    const hit = out.find((c) => c.derivativeId === "v1-chunk-2")!
    expect(hit.vectorScore).toBe(0.92)
    expect(hit.keywordScore).toBe(0)
    expect(hit.fusedScore).toBeCloseTo(0.4 * 0.92, 6)
  })

  it("注入真实分数：关键词命中项的向量分也来自映射（不混算 hash）", () => {
    const snapshot = makeSnapshot()
    const chunksById = makeChunksById()
    const allowed = new Set(["v1-chunk-1", "v1-chunk-2"])
    const scores = new Map([["v1-chunk-1", 0.8]])
    const out = hybridRetrieve(snapshot, chunksById, "退货", allowed, 5, scores)
    const hit = out.find((c) => c.derivativeId === "v1-chunk-1")!
    expect(hit.keywordScore).toBe(1)
    expect(hit.vectorScore).toBe(0.8)
  })

  it("不注入：保持 hash stub 确定性基线（零重叠查询仅关键词命中进入候选）", () => {
    const snapshot = makeSnapshot()
    const chunksById = makeChunksById()
    const allowed = new Set(["v1-chunk-1", "v1-chunk-2"])
    const out = hybridRetrieve(snapshot, chunksById, "退货", allowed, 5)
    // hash 向量兜底：chunk-2 与「退货」零 token 重叠 → 余弦 0 → 不入候选
    expect(out).toHaveLength(1)
    const hit = out.find((c) => c.derivativeId === "v1-chunk-1")!
    expect(hit.keywordScore).toBe(1)
    expect(hit.vectorScore).toBeGreaterThan(0)
  })
})

// ─── Store 管线接入 ────────────────────────────────────────────────────

describe("KnowledgeAssetStore 向量管线（P1）", () => {
  it("index + provider real 模式 → 整版本写入向量并记录 zai 模型版本", async () => {
    const { sink, events } = collectAudit()
    const vectorStore = makeFakeVectorStore()
    const fakeResponse = {
      ok: true,
      json: async () => ({ data: [{ embedding: new Array(REAL_EMBEDDING_DIM).fill(0.1), index: 0 }, { embedding: new Array(REAL_EMBEDDING_DIM).fill(0.2), index: 1 }] }),
    }
    const provider = new EmbeddingProvider({ apiKey: "test-real-key", fetchImpl: vi.fn().mockResolvedValue(fakeResponse) })
    const store = new KnowledgeAssetStore({ audit: sink, vectorStore, embeddingProvider: provider }, seqId("id"))

    const { asset } = await store.ingest(makeIngest() as never)
    await store.index(asset.assetId, { taskId: "t", workflowRunId: "w", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace" })

    expect(vectorStore.calls.replace).toHaveLength(1)
    expect(vectorStore.calls.replace[0].count).toBe(2)
    expect(vectorStore.calls.replace[0].modelVersion).toBe(REAL_EMBEDDING_MODEL_VERSION)

    const indexAudit = events.find((e) => e.action === AuditAction.KNOWLEDGE_ASSET_INDEX)
    expect(indexAudit?.contextSnapshot).toMatchObject({ vectorMode: "real" })
  })

  it("index + provider fallback 模式 → 不写向量库，审计 vectorMode=fallback", async () => {
    const { sink, events } = collectAudit()
    const vectorStore = makeFakeVectorStore()
    const provider = new EmbeddingProvider({ apiKey: undefined, fetchImpl: vi.fn() })
    const store = new KnowledgeAssetStore({ audit: sink, vectorStore, embeddingProvider: provider }, seqId("id"))

    const { asset } = await store.ingest(makeIngest() as never)
    await store.index(asset.assetId, { taskId: "t", workflowRunId: "w", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace" })

    expect(vectorStore.calls.replace).toHaveLength(0)
    const indexAudit = events.find((e) => e.action === AuditAction.KNOWLEDGE_ASSET_INDEX)
    expect(indexAudit?.contextSnapshot).toMatchObject({ vectorMode: "fallback" })
  })

  it("向量写入失败 → index 不中断（降级），资产仍进入 indexed 状态", async () => {
    const { sink } = collectAudit()
    const vectorStore = makeFakeVectorStore({ fail: true })
    const fakeResponse = { ok: true, json: async () => ({ data: [{ embedding: new Array(REAL_EMBEDDING_DIM).fill(0.1), index: 0 }] }) }
    const provider = new EmbeddingProvider({ apiKey: "test-real-key", fetchImpl: vi.fn().mockResolvedValue(fakeResponse) })
    const store = new KnowledgeAssetStore({ audit: sink, vectorStore, embeddingProvider: provider }, seqId("id"))

    const { asset } = await store.ingest(makeIngest() as never)
    const snapshot = await store.index(asset.assetId, { taskId: "t", workflowRunId: "w", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace" })
    // 降级：快照模型版本回落 hash stub
    expect(snapshot.embeddingModelVersion).not.toBe(REAL_EMBEDDING_MODEL_VERSION)
    expect(asset.status).toBe("indexed")
  })

  it("query：库内有 real 向量 → 向量分参与融合；库内无向量 → 纯 hash 路径", async () => {
    const { sink } = collectAudit()

    // 完整门禁链构建 active 快照（与 knowledge-store.test.ts 的 buildActiveAsset 同构）
    async function buildActive(
      store: KnowledgeAssetStore,
      vectorStore: ReturnType<typeof makeFakeVectorStore>,
      provider: EmbeddingProvider,
    ) {
      const { asset, version } = await store.ingest(makeIngest() as never)
      const snapshot = await store.index(asset.assetId, { taskId: "t", workflowRunId: "w", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace" })
      await store.evaluate(asset.assetId, { taskId: "t", workflowRunId: "w", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace" })
      await store.approve(asset.assetId, { taskId: "t", workflowRunId: "w", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace" })
      store.registerGoldenDataset({
        datasetId: "ds-1",
        version: "1.0.0",
        questions: [{ question: "退货政策", expectedEvidenceAssetVersionIds: [version.assetVersionId], riskTags: [] }],
      })
      const report = await store.runEvaluation({
        taskId: "t", workflowRunId: "w", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace",
        candidateIndexSnapshotId: snapshot.indexSnapshotId, baselineIndexSnapshotId: snapshot.indexSnapshotId,
        datasetId: "ds-1", policySnapshotId: "policy-1",
      })
      await store.promote(snapshot.indexSnapshotId, {
        taskId: "t", workflowRunId: "w", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-p",
        evaluationReportId: report.evaluationId, approvalId: "ap-1",
      })
      return { asset, version }
    }

    // 场景 A：查询嵌入为 fallback（无 Key）→ 不应走真实向量路（即使 fake 报告有向量）
    const vectorStoreA = makeFakeVectorStore({ hasVectors: true, hits: [{ derivativeId: "", score: 0.9 }] })
    const storeA = new KnowledgeAssetStore(
      { audit: sink, vectorStore: vectorStoreA, embeddingProvider: new EmbeddingProvider({ apiKey: undefined, fetchImpl: vi.fn() }) },
      seqId("id"),
    )
    await buildActive(storeA, vectorStoreA, storeA["embeddingProvider"] as EmbeddingProvider)
    await storeA.query(makeQuery() as never)
    expect(vectorStoreA.calls.search).toHaveLength(0)

    // 场景 B：real 查询嵌入 + fake 命中 → search 被调用且限定 zai 模型版本
    const vectorStoreB = makeFakeVectorStore({ hasVectors: true, hits: [] })
    const realProvider = new EmbeddingProvider({
      apiKey: "test-real-key",
      fetchImpl: vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: [{ embedding: new Array(REAL_EMBEDDING_DIM).fill(0.3), index: 0 }] }) }),
    })
    const storeB = new KnowledgeAssetStore({ audit: sink, vectorStore: vectorStoreB, embeddingProvider: realProvider }, seqId("id"))
    await buildActive(storeB, vectorStoreB, realProvider)
    await storeB.query(makeQuery() as never)
    expect(vectorStoreB.calls.search).toHaveLength(1)
    expect(vectorStoreB.calls.search[0]).toBe(REAL_EMBEDDING_MODEL_VERSION)
  })

  it("审计枚举收口：store 全部 knowledge.* 动作与 AuditAction 枚举一致", async () => {
    const { sink, events } = collectAudit()
    const store = new KnowledgeAssetStore({ audit: sink }, seqId("id"))
    const { asset } = await store.ingest(makeIngest() as never)
    await store.index(asset.assetId, { taskId: "t", workflowRunId: "w", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace" })
    await store.revoke(asset.assetId, { tenantId: "tenant-a", actorId: "alice", workflowRunId: "w", auditTraceId: "trace2", taskId: "t" })

    const actions = events.map((e) => e.action)
    expect(actions).toContain(AuditAction.KNOWLEDGE_ASSET_CREATE)
    expect(actions).toContain(AuditAction.KNOWLEDGE_ASSET_INDEX)
    expect(actions).toContain(AuditAction.KNOWLEDGE_ASSET_REVOKE)
    // 枚举值即历史字面量（AuditLog 检索不断链）
    expect(AuditAction.KNOWLEDGE_ASSET_CREATE).toBe("knowledge.asset.create")
    expect(AuditAction.KNOWLEDGE_QUERY).toBe("knowledge.query")
  })
})
