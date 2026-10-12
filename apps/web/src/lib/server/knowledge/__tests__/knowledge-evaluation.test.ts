/**
 * 评估门禁 + 影子索引测试（KB-6）
 *
 * 覆盖工单 3 项测试门禁：
 * 1. evaluation fail 时 promote 必须被拒绝。
 * 2. shadow query 不改变 active snapshot。
 * 3. 评估报告必须绑定 datasetVersion 与 policySnapshotId。
 */
import { describe, it, expect } from "vitest"

import { KnowledgeAssetStore } from "../store"
import type { KnowledgeAuditEvent, KnowledgeGoldenDataset } from "../types"

function seqId(prefix: string) {
  let n = 0
  return { next() { n += 1; return `${prefix}-${n}` } }
}

function collectAudit(): { events: KnowledgeAuditEvent[]; sink: { write(e: KnowledgeAuditEvent): void } } {
  const events: KnowledgeAuditEvent[] = []
  return { events, sink: { write(e) { events.push(e) } } }
}

function makeIngest(overrides: Record<string, unknown> = {}) {
  return {
    taskId: "task-1",
    workflowRunId: "wf-1",
    tenantId: "tenant-a",
    actor: { type: "user", id: "alice", roles: ["viewer"] } as const,
    auditTraceId: "trace-1",
    policySnapshotId: "policy-1",
    asset: {
      kind: "document",
      source: "upload",
      contentDigest: "sha256:aaa",
      mimeType: "text/plain",
      title: "文档A",
      businessDomain: "product",
      sensitivity: "internal",
      retentionPolicyId: "rp-1",
    },
    accessPolicy: { aclVersion: "1.0.0", principals: ["alice"] },
    ingestPolicy: { requestedBy: "alice", scanProfile: "standard", publishMode: "approval_required" },
    content: "品牌主色 蓝色",
    ...overrides,
  }
}

function makeQuery(query: string) {
  return {
    taskId: "task-q",
    workflowRunId: "wf-q",
    tenantId: "tenant-a",
    actor: { type: "user", id: "alice", roles: ["viewer"] } as const,
    auditTraceId: "trace-q",
    policySnapshotId: "policy-1",
    query,
    purpose: "answer",
    retrievalMode: "hybrid",
    evidenceRequirement: { minCitations: 1, freshnessPolicy: "prefer_latest", allowUnverifiedSources: false },
    governance: { riskLevel: "low", approvalStatus: "not_required" },
  }
}

/** 建立 candidate 快照（index + evaluate + approve，未 promote）。 */
async function buildCandidate(store: KnowledgeAssetStore, versionId: string, assetId: string) {
  const snapshot = await store.index(assetId, {
    taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
  })
  await store.evaluate(assetId, {
    taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
  })
  await store.approve(assetId, {
    taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
  })
  return snapshot
}

function makeDataset(assetVersionId: string, hitCount: number, missCount: number): KnowledgeGoldenDataset {
  const questions: KnowledgeGoldenDataset["questions"] = []
  for (let i = 0; i < hitCount; i++) {
    questions.push({ question: "品牌主色", expectedEvidenceAssetVersionIds: [assetVersionId], riskTags: [] })
  }
  for (let i = 0; i < missCount; i++) {
    questions.push({ question: "完全不存在的词 zzz", expectedEvidenceAssetVersionIds: ["av-nonexistent"], riskTags: [] })
  }
  return { datasetId: "ds-1", version: "1.0.0", questions }
}

describe("KB-6 门禁 1：evaluation fail 时 promote 必须被拒绝", () => {
  it("评估 fail 的报告不能用于 promote", async () => {
    const store = new KnowledgeAssetStore({}, seqId("id"))
    const { asset, version } = await store.ingest(makeIngest(), { actorId: "alice" })
    const candidate = await buildCandidate(store, version.assetVersionId, asset.assetId)

    // 金标数据集：0 命中 1 未命中 → coverage=0 → fail。
    const dataset = makeDataset(version.assetVersionId, 0, 1)
    store.registerGoldenDataset(dataset)
    const report = await store.runEvaluation({
      taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
      candidateIndexSnapshotId: candidate.indexSnapshotId,
      baselineIndexSnapshotId: candidate.indexSnapshotId,
      datasetId: "ds-1",
      policySnapshotId: "policy-1",
    })
    expect(report.status).toBe("fail")

    // 用 fail 报告 promote 必须被拒绝。
    await expect(
      store.promote(candidate.indexSnapshotId, {
        taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
        evaluationReportId: report.evaluationId, approvalId: "approval-1",
      }),
    ).rejects.toThrow(/禁止 promote/)
  })

  it("评估 pass 的报告可 promote", async () => {
    const store = new KnowledgeAssetStore({}, seqId("id"))
    const { asset, version } = await store.ingest(makeIngest(), { actorId: "alice" })
    const candidate = await buildCandidate(store, version.assetVersionId, asset.assetId)

    // 金标数据集：1 命中 0 未命中 → coverage=1 → pass。
    const dataset = makeDataset(version.assetVersionId, 1, 0)
    store.registerGoldenDataset(dataset)
    const report = await store.runEvaluation({
      taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
      candidateIndexSnapshotId: candidate.indexSnapshotId,
      baselineIndexSnapshotId: candidate.indexSnapshotId,
      datasetId: "ds-1",
      policySnapshotId: "policy-1",
    })
    expect(report.status).toBe("pass")

    await store.promote(candidate.indexSnapshotId, {
      taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
      evaluationReportId: report.evaluationId, approvalId: "approval-1",
    })
    expect(store.getActiveSnapshotId()).toBe(candidate.indexSnapshotId)
  })
})

describe("KB-6 门禁 2：shadow query 不改变 active snapshot", () => {
  it("shadowQuery 前后 activeSnapshotId 不变", async () => {
    const store = new KnowledgeAssetStore({}, seqId("id"))
    const { asset, version } = await store.ingest(makeIngest(), { actorId: "alice" })
    const candidate = await buildCandidate(store, version.assetVersionId, asset.assetId)
    // 先 promote 一个 active。
    const dataset = makeDataset(version.assetVersionId, 1, 0)
    store.registerGoldenDataset(dataset)
    const report = await store.runEvaluation({
      taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
      candidateIndexSnapshotId: candidate.indexSnapshotId, baselineIndexSnapshotId: candidate.indexSnapshotId,
      datasetId: "ds-1", policySnapshotId: "policy-1",
    })
    await store.promote(candidate.indexSnapshotId, {
      taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
      evaluationReportId: report.evaluationId, approvalId: "approval-1",
    })
    const activeBefore = store.getActiveSnapshotId()

    // 用第二个 candidate 做 shadow query。
    const { asset: a2, version: v2 } = await store.ingest(makeIngest({ title: "文档B", content: "价格 折扣" }), { actorId: "alice" })
    const candidate2 = await buildCandidate(store, v2.assetVersionId, a2.assetId)

    const shadow = await store.shadowQuery(makeQuery("品牌主色"), candidate2.indexSnapshotId)
    expect(shadow.productionUsed).toBe("active")
    expect(store.getActiveSnapshotId()).toBe(activeBefore)
  })
})

describe("KB-6 门禁 3：评估报告绑定 datasetVersion 与 policySnapshotId", () => {
  it("评估报告含 datasetVersion 与 policySnapshotId", async () => {
    const store = new KnowledgeAssetStore({}, seqId("id"))
    const { asset, version } = await store.ingest(makeIngest(), { actorId: "alice" })
    const candidate = await buildCandidate(store, version.assetVersionId, asset.assetId)
    const dataset = makeDataset(version.assetVersionId, 1, 0)
    store.registerGoldenDataset(dataset)

    const report = await store.runEvaluation({
      taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
      candidateIndexSnapshotId: candidate.indexSnapshotId, baselineIndexSnapshotId: candidate.indexSnapshotId,
      datasetId: "ds-1", policySnapshotId: "policy-1",
    })

    expect(report.datasetVersion).toBe("1.0.0")
    expect(report.policySnapshotId).toBe("policy-1")
    expect(report.datasetId).toBe("ds-1")
  })
})

describe("KB-6 评估失败生成 Proposal", () => {
  it("fail 评估产生 knowledge.evaluation.proposal 审计", async () => {
    const audit = collectAudit()
    const store = new KnowledgeAssetStore({ audit: audit.sink }, seqId("id"))
    const { asset, version } = await store.ingest(makeIngest(), { actorId: "alice" })
    const candidate = await buildCandidate(store, version.assetVersionId, asset.assetId)
    const dataset = makeDataset(version.assetVersionId, 0, 1)
    store.registerGoldenDataset(dataset)

    await store.runEvaluation({
      taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
      candidateIndexSnapshotId: candidate.indexSnapshotId, baselineIndexSnapshotId: candidate.indexSnapshotId,
      datasetId: "ds-1", policySnapshotId: "policy-1",
    })

    const proposal = audit.events.find((e) => e.action === "knowledge.evaluation.proposal")
    expect(proposal).toBeTruthy()
    expect(proposal!.detail).toContain("阻断")
  })
})
