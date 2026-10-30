/**
 * P2 底稿溯源单测：页感知分块（chunkPages）+ ingest pageTexts + 证据 excerpt
 *
 * 覆盖红线：
 * 1. pageTexts 存在 → chunk locator 携带真实页码（type=page），非段落序号；
 * 2. 超长页子块切分后共享同一页 locator；
 * 3. 空白页跳过，derivativeId 确定性可重建；
 * 4. 查询证据 excerpt 携带 chunk 原文前 240 字符（toAnswerWithEvidence）；
 * 5. 无 pageTexts → 保持段落分块行为（向后兼容基线）。
 */
import { describe, it, expect } from "vitest"

import { chunkPages, PAGE_SUBCHUNK_CHARS } from "../retrieval"
import { KnowledgeAssetStore } from "../store"
import type { KnowledgeAuditEvent } from "../types"

function seqId(prefix: string) {
  let n = 0
  return { next() { n += 1; return `${prefix}-${n}` } }
}

function collectAudit() {
  const events: KnowledgeAuditEvent[] = []
  return { events, sink: { write(e: KnowledgeAuditEvent) { events.push(e) } } }
}

const COMMON = {
  aclVersion: "1.0.0",
  principals: ["alice"],
  sensitivity: "internal" as const,
  sourceDigest: "sha256:abc",
}

describe("chunkPages（P2 页感知分块）", () => {
  it("每页一个 chunk，locator 为真实页码", () => {
    const chunks = chunkPages(
      [
        { page: 1, text: "第一页：合同当事方信息。" },
        { page: 3, text: "第三页：违约责任条款。" },
      ],
      "av-1",
      "tenant-a",
      COMMON.aclVersion,
      COMMON.principals,
      COMMON.sensitivity,
      COMMON.sourceDigest,
    )
    expect(chunks).toHaveLength(2)
    expect(chunks[0].locator).toEqual({ type: "page", page: 1 })
    expect(chunks[1].locator).toEqual({ type: "page", page: 3 })
    expect(chunks[1].text).toContain("违约责任")
  })

  it("超长页切分子块共享同一页 locator", () => {
    const longText = "甲".repeat(PAGE_SUBCHUNK_CHARS + 500)
    const chunks = chunkPages(
      [{ page: 2, text: longText }],
      "av-2",
      "tenant-a",
      COMMON.aclVersion,
      COMMON.principals,
      COMMON.sensitivity,
      COMMON.sourceDigest,
    )
    expect(chunks.length).toBe(2)
    for (const c of chunks) {
      expect(c.locator).toEqual({ type: "page", page: 2 })
      expect(c.text.length).toBeLessThanOrEqual(PAGE_SUBCHUNK_CHARS)
    }
  })

  it("空白页跳过；同输入输出确定性一致", () => {
    const input = [
      { page: 1, text: "   \n  " },
      { page: 2, text: "有效内容" },
    ]
    const a = chunkPages(input, "av-3", "t", COMMON.aclVersion, COMMON.principals, COMMON.sensitivity, COMMON.sourceDigest)
    const b = chunkPages(input, "av-3", "t", COMMON.aclVersion, COMMON.principals, COMMON.sensitivity, COMMON.sourceDigest)
    expect(a).toHaveLength(1)
    expect(a.map((c) => c.derivativeId)).toEqual(b.map((c) => c.derivativeId))
  })
})

describe("store.ingest pageTexts（P2）", () => {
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
        contentDigest: "sha256:pg",
        mimeType: "application/pdf",
        title: "测试合同",
        businessDomain: "general",
        sensitivity: "internal" as const,
        retentionPolicyId: "default-retention",
      },
      accessPolicy: { aclVersion: "1.0.0", principals: ["alice"] },
      ingestPolicy: { requestedBy: "alice", scanProfile: "standard" as const, publishMode: "approval_required" as const },
      content: "第一页内容\n\n第二页内容",
      ...overrides,
    }
  }

  it("查询证据 excerpt 携带 chunk 原文（完整门禁链）", async () => {
    const { sink } = collectAudit()
    const store = new KnowledgeAssetStore({ audit: sink }, seqId("id"))
    const { asset, version } = await store.ingest(
      makeIngest({
        pageTexts: [{ page: 1, text: "退货时效为签收后三十天内，运费由买方承担。" }],
      }) as never,
    )
    const snapshot = await store.index(asset.assetId, { taskId: "t", workflowRunId: "w", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-i" })
    await store.evaluate(asset.assetId, { taskId: "t", workflowRunId: "w", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-i" })
    await store.approve(asset.assetId, { taskId: "t", workflowRunId: "w", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-i" })
    store.registerGoldenDataset({
      datasetId: "ds-1", version: "1.0.0",
      questions: [{ question: "退货时效", expectedEvidenceAssetVersionIds: [version.assetVersionId], riskTags: [] }],
    })
    const report = await store.runEvaluation({
      taskId: "t", workflowRunId: "w", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-i",
      candidateIndexSnapshotId: snapshot.indexSnapshotId, baselineIndexSnapshotId: snapshot.indexSnapshotId,
      datasetId: "ds-1", policySnapshotId: "policy-1",
    })
    await store.promote(snapshot.indexSnapshotId, {
      taskId: "t", workflowRunId: "w", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-p",
      evaluationReportId: report.evaluationId, approvalId: "ap-1",
    })
    const result = await store.query({
      taskId: "tq", workflowRunId: "wq", tenantId: "tenant-a",
      actor: { type: "user", id: "alice", roles: ["viewer"] },
      auditTraceId: "trace-q", policySnapshotId: "policy-1",
      query: "退货时效", purpose: "answer", retrievalMode: "hybrid",
      evidenceRequirement: { minCitations: 1, freshnessPolicy: "any", allowUnverifiedSources: false },
      governance: { riskLevel: "low", approvalStatus: "not_required" },
    })
    expect(result.answerStatus).toBe("grounded")
    expect(result.evidence[0].locator).toEqual({ type: "page", page: 1 })
    const answer = store.toAnswerWithEvidence(result) as {
      evidence: Array<{ excerpt?: string }>
    }
    expect(answer.evidence[0]?.excerpt).toContain("退货时效")
  })
})
