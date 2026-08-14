/**
 * KnowledgeAssetStore 单元测试（KB-1）
 *
 * 覆盖工单 4 项测试门禁：
 * 1. 无权限用户不能检索到 restricted 资产。
 * 2. 资产撤销后，新查询不能返回旧证据。
 * 3. 无证据时返回 insufficient_evidence，不得编造答案。
 * 4. 每次查询必须生成 KnowledgeEvidenceReceipt。
 *
 * 另验证审计链：queryId → assetVersionId → indexSnapshotId 可回溯。
 */
import { describe, it, expect } from "vitest"

import { KnowledgeAssetStore } from "../store"
import type { KnowledgeAuditEvent } from "../types"

/** 确定性 ID 生成器，便于断言。 */
function seqId(prefix: string) {
  let n = 0
  return {
    next() {
      n += 1
      return `${prefix}-${n}`
    },
  }
}

function collectAudit(): { events: KnowledgeAuditEvent[]; sink: { write(e: KnowledgeAuditEvent): void } } {
  const events: KnowledgeAuditEvent[] = []
  return {
    events,
    sink: { write(e) { events.push(e) } },
  }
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
      title: "产品手册",
      businessDomain: "product",
      sensitivity: "internal",
      retentionPolicyId: "rp-1",
    },
    accessPolicy: {
      aclVersion: "1.0.0",
      principals: ["alice", "bob"],
    },
    ingestPolicy: {
      requestedBy: "alice",
      scanProfile: "standard",
      publishMode: "auto_if_low_risk",
    },
    content: "主 CTA 按钮应该使用品牌主色 #0057FF。\n\n点击按钮触发询盘提交。",
    ...overrides,
  }
}

function makeQuery(overrides: Record<string, unknown> = {}) {
  return {
    taskId: "task-2",
    workflowRunId: "wf-2",
    tenantId: "tenant-a",
    actor: { type: "user", id: "alice", roles: ["viewer"] } as const,
    auditTraceId: "trace-2",
    policySnapshotId: "policy-1",
    query: "CTA 使用什么颜色",
    purpose: "answer",
    retrievalMode: "hybrid",
    evidenceRequirement: {
      minCitations: 1,
      freshnessPolicy: "prefer_latest",
      allowUnverifiedSources: false,
    },
    governance: {
      riskLevel: "low",
      approvalStatus: "not_required",
    },
    ...overrides,
  }
}

/** 生成 pass 评估报告，返回 evaluationId。 */
async function makePassReport(store: KnowledgeAssetStore, assetVersionId: string, snapshotId: string): Promise<string> {
  store.registerGoldenDataset({
    datasetId: "ds-1",
    version: "1.0.0",
    questions: [{ question: "品牌主色", expectedEvidenceAssetVersionIds: [assetVersionId], riskTags: [] }],
  })
  const report = await store.runEvaluation({
    taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
    candidateIndexSnapshotId: snapshotId, baselineIndexSnapshotId: snapshotId, datasetId: "ds-1", policySnapshotId: "policy-1",
  })
  return report.evaluationId
}

async function buildActiveAsset(
  store: KnowledgeAssetStore,
  overrides: Record<string, unknown> = {},
) {
  const { asset, version } = await store.ingest(makeIngest(overrides), {
    actorId: "alice",
  })
  const snapshot = await store.index(asset.assetId, {
    taskId: "task-1",
    workflowRunId: "wf-1",
    tenantId: "tenant-a",
    actorId: "alice",
    auditTraceId: "trace-1",
  })
  await store.evaluate(asset.assetId, {
    taskId: "task-1",
    workflowRunId: "wf-1",
    tenantId: "tenant-a",
    actorId: "alice",
    auditTraceId: "trace-1",
  })
  await store.approve(asset.assetId, {
    taskId: "task-1",
    workflowRunId: "wf-1",
    tenantId: "tenant-a",
    actorId: "alice",
    auditTraceId: "trace-1",
  })
  const evaluationId = await makePassReport(store, version.assetVersionId, snapshot.indexSnapshotId)
  await store.promote(snapshot.indexSnapshotId, {
    taskId: "task-1",
    workflowRunId: "wf-1",
    tenantId: "tenant-a",
    actorId: "alice",
    auditTraceId: "trace-1",
    evaluationReportId: evaluationId,
    approvalId: "approval-1",
  })
  return { asset, version }
}

describe("KB-1 门禁 1：无权限用户不能检索到 restricted/受限资产", () => {
  it("restricted 资产仅授权主体可检索，未授权主体返回 access_denied", async () => {
    const audit = collectAudit()
    const store = new KnowledgeAssetStore({ audit: audit.sink }, seqId("id"))

    // alice 创建 restricted 资产，principal 仅 alice。
    await buildActiveAsset(store, {
      asset: {
        kind: "document",
        source: "upload",
        contentDigest: "sha256:restricted",
        mimeType: "text/plain",
        title: "机密定价",
        businessDomain: "pricing",
        sensitivity: "restricted",
        retentionPolicyId: "rp-1",
      },
      accessPolicy: { aclVersion: "1.0.0", principals: ["alice"] },
    })

    // 未授权主体 carol 查询。
    const res = await store.query(
      makeQuery({ actor: { type: "user", id: "carol", roles: ["viewer"] } }),
    )

    expect(res.answerStatus).toBe("access_denied")
    expect(res.evidence).toHaveLength(0)
    expect(res.answer).toBe("")

    const denied = audit.events.find((e) => e.action === "knowledge.access.denied")
    expect(denied).toBeTruthy()
    expect(denied!.tenantId).toBe("tenant-a")
  })

  it("授权主体可检索到 restricted 资产", async () => {
    const store = new KnowledgeAssetStore({}, seqId("id"))
    await buildActiveAsset(store, {
      asset: {
        kind: "document",
        source: "upload",
        contentDigest: "sha256:restricted2",
        mimeType: "text/plain",
        title: "机密定价",
        businessDomain: "pricing",
        sensitivity: "restricted",
        retentionPolicyId: "rp-1",
      },
      accessPolicy: { aclVersion: "1.0.0", principals: ["alice"] },
    })
    const res = await store.query(makeQuery({ query: "CTA 颜色" }))
    expect(res.answerStatus).toBe("grounded")
  })
})

describe("KB-1 门禁 2：资产撤销后新查询不能返回旧证据", () => {
  it("revoke 后查询不返回该资产证据", async () => {
    const store = new KnowledgeAssetStore({}, seqId("id"))
    const { asset } = await buildActiveAsset(store)

    // 撤销前可检索。
    const before = await store.query(makeQuery({ query: "CTA 颜色" }))
    expect(before.answerStatus).toBe("grounded")
    expect(before.evidence.some((e) => e.assetVersionId === asset.activeVersionId)).toBe(true)

    // 撤销。
    await store.revoke(asset.assetId, {
      taskId: "task-3",
      workflowRunId: "wf-3",
      tenantId: "tenant-a",
      actorId: "alice",
      auditTraceId: "trace-3",
    })

    // 撤销后查询：不返回旧证据。
    const after = await store.query(makeQuery({ query: "CTA 颜色" }))
    expect(after.evidence.every((e) => e.assetVersionId !== asset.activeVersionId)).toBe(true)
  })
})

describe("KB-1 门禁 3：无证据时返回 insufficient_evidence，不得编造答案", () => {
  it("空库查询返回 insufficient_evidence 且 answer 为空", async () => {
    const store = new KnowledgeAssetStore({}, seqId("id"))
    const res = await store.query(makeQuery({ query: "任何问题" }))
    expect(res.answerStatus).toBe("insufficient_evidence")
    expect(res.answer).toBe("")
    expect(res.evidence).toHaveLength(0)
  })
})

describe("KB-1 门禁 4：每次查询必须生成 KnowledgeEvidenceReceipt", () => {
  it("grounded 查询生成回执，且可回溯 queryId → assetVersionId → indexSnapshotId", async () => {
    const store = new KnowledgeAssetStore({}, seqId("id"))
    const { asset, version } = await buildActiveAsset(store)

    const res = await store.query(makeQuery({ query: "CTA 颜色" }))
    expect(res.receipt).toBeTruthy()
    expect(res.receipt.receiptId).toBeTruthy()
    expect(res.receipt.answerStatus).toBe("grounded")
    expect(res.receipt.indexSnapshotId).toBe(store.getActiveSnapshotId())

    // 审计链回溯。
    expect(res.receipt.queryId).toBe(res.knowledgeQueryId)
    expect(res.evidence.every((e) => e.assetVersionId === version.assetVersionId)).toBe(true)
    expect(res.evidence.every((e) => e.aclDecisionId)).toBe(true)

    // 回执可从 store 按 ID 取回（同租户）。
    const fetched = store.getReceipt(res.receipt.receiptId, "tenant-a")
    expect(fetched).toBeTruthy()
    expect(fetched!.queryId).toBe(res.knowledgeQueryId)
  })

  it("insufficient_evidence 查询也生成回执", async () => {
    const store = new KnowledgeAssetStore({}, seqId("id"))
    const res = await store.query(makeQuery({ query: "无内容" }))
    expect(res.receipt).toBeTruthy()
    expect(res.receipt.answerStatus).toBe("insufficient_evidence")
  })
})

describe("KB-1 审计链完整性", () => {
  it("资产创建/索引/查询/证据生成/权限拒绝均写审计，绑定 taskId/workflowRunId/tenantId/auditTraceId", async () => {
    const audit = collectAudit()
    const store = new KnowledgeAssetStore({ audit: audit.sink }, seqId("id"))

    const { asset } = await buildActiveAsset(store)
    await store.query(makeQuery({ query: "CTA 颜色" }))

    const actions = new Set(audit.events.map((e) => e.action))
    expect(actions.has("knowledge.asset.create")).toBe(true)
    expect(actions.has("knowledge.asset.index")).toBe(true)
    expect(actions.has("knowledge.query")).toBe(true)
    expect(actions.has("knowledge.evidence.generate")).toBe(true)

    for (const e of audit.events) {
      expect(e.taskId).toBeTruthy()
      expect(e.workflowRunId).toBeTruthy()
      expect(e.tenantId).toBe("tenant-a")
      expect(e.auditTraceId).toBeTruthy()
    }
  })
})
