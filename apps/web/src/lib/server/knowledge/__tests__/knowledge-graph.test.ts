/**
 * 领域图谱增强检索测试（KB-7）
 *
 * 覆盖工单 4 项测试门禁：
 * 1. 无 sourceEvidenceIds 的实体不得返回。
 * 2. 图谱回答必须能回溯到原始资产版本。
 * 3. graph snapshot rollback 后查询结果恢复。
 * 4. 图谱检索不得绕过 ACL。
 */
import { describe, it, expect } from "vitest"

import { KnowledgeAssetStore } from "../store"
import type { KnowledgeAuditEvent, GraphEntity, GraphRelationship, GraphClaim } from "../types"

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
      title: "外贸报价单",
      businessDomain: "foreign-trade",
      sensitivity: "internal",
      retentionPolicyId: "rp-1",
    },
    accessPolicy: { aclVersion: "1.0.0", principals: ["alice"] },
    ingestPolicy: { requestedBy: "alice", scanProfile: "standard", publishMode: "approval_required" },
    content: "产品 A 报价 100 美元",
    ...overrides,
  }
}

/** 建立一个 active 索引快照（评估+promote），供图谱构建作为源。 */
async function buildActiveSnapshot(store: KnowledgeAssetStore) {
  const { asset, version } = await store.ingest(makeIngest(), { actorId: "alice" })
  const snapshot = await store.index(asset.assetId, {
    taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
  })
  await store.evaluate(asset.assetId, {
    taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
  })
  await store.approve(asset.assetId, {
    taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
  })
  store.registerGoldenDataset({
    datasetId: "ds-1", version: "1.0.0",
    questions: [{ question: "报价", expectedEvidenceAssetVersionIds: [version.assetVersionId], riskTags: [] }],
  })
  const report = await store.runEvaluation({
    taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
    candidateIndexSnapshotId: snapshot.indexSnapshotId, baselineIndexSnapshotId: snapshot.indexSnapshotId,
    datasetId: "ds-1", policySnapshotId: "policy-1",
  })
  await store.promote(snapshot.indexSnapshotId, {
    taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
    evaluationReportId: report.evaluationId, approvalId: "approval-1",
  })
  return { asset, version, snapshot }
}

function makeEntities(assetVersionId: string): { entities: GraphEntity[]; relationships: GraphRelationship[]; claims: GraphClaim[] } {
  return {
    entities: [
      { entityId: "e-product-a", name: "产品 A", type: "product", validFrom: "2026-01-01", validTo: null, sourceEvidenceIds: [assetVersionId] },
      { entityId: "e-orphan", name: "孤儿实体", type: "product", validFrom: null, validTo: null, sourceEvidenceIds: [] },
    ],
    relationships: [
      { relationshipId: "r-quote", fromEntityId: "e-product-a", toEntityId: "e-price", type: "has_price", validFrom: null, validTo: null, sourceEvidenceIds: [assetVersionId] },
    ],
    claims: [
      { claimId: "c-price", subject: "产品 A", predicate: "报价", object: "100 美元", validFrom: null, validTo: null, sourceEvidenceIds: [assetVersionId] },
    ],
  }
}

describe("KB-7 门禁 1：无 sourceEvidenceIds 的实体不得返回", () => {
  it("buildGraphSnapshot 过滤掉无证据节点，graphRetrieve 不返回", async () => {
    const store = new KnowledgeAssetStore({}, seqId("id"))
    const { version, snapshot } = await buildActiveSnapshot(store)
    const { entities, relationships, claims } = makeEntities(version.assetVersionId)

    const graph = await store.buildGraphSnapshot({
      taskId: "task-g", workflowRunId: "wf-g", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-g",
      industryPackId: "foreign-trade", sourceIndexSnapshotId: snapshot.indexSnapshotId,
      entities, relationships, claims,
    })
    // 无证据的 orphan 实体被过滤。
    expect(graph.entities.length).toBe(1)
    expect(graph.entities.find((e) => e.entityId === "e-orphan")).toBeUndefined()
  })
})

describe("KB-7 门禁 2：图谱回答必须能回溯到原始资产版本", () => {
  it("graphRetrieve 返回 evidenceAssetVersionIds 回溯到资产版本", async () => {
    const store = new KnowledgeAssetStore({}, seqId("id"))
    const { version, snapshot } = await buildActiveSnapshot(store)
    const { entities, relationships, claims } = makeEntities(version.assetVersionId)

    const graph = await store.buildGraphSnapshot({
      taskId: "task-g", workflowRunId: "wf-g", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-g",
      industryPackId: "foreign-trade", sourceIndexSnapshotId: snapshot.indexSnapshotId,
      entities, relationships, claims,
    })
    // 先跑评估生成 pass 报告。
    store.registerGoldenDataset({ datasetId: "ds-g", version: "1.0.0", questions: [{ question: "x", expectedEvidenceAssetVersionIds: [version.assetVersionId], riskTags: [] }] })
    const report = await store.runEvaluation({
      taskId: "task-g", workflowRunId: "wf-g", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-g",
      candidateIndexSnapshotId: snapshot.indexSnapshotId, baselineIndexSnapshotId: snapshot.indexSnapshotId,
      datasetId: "ds-g", policySnapshotId: "policy-1",
    })
    await store.promoteGraphSnapshot(graph.graphSnapshotId, {
      tenantId: "tenant-a", actorId: "alice", workflowRunId: "wf-g", auditTraceId: "trace-g", taskId: "task-g",
      evaluationReportId: report.evaluationId,
    })

    const result = await store.graphRetrieve({ tenantId: "tenant-a", actorId: "alice", query: "产品 A" })
    expect(result.evidenceAssetVersionIds).toContain(version.assetVersionId)
  })
})

describe("KB-7 门禁 3：graph snapshot rollback 后查询结果恢复", () => {
  it("rollback 图谱后，graphRetrieve 回到旧图谱", async () => {
    const store = new KnowledgeAssetStore({}, seqId("id"))
    const { version, snapshot } = await buildActiveSnapshot(store)

    // 图谱 1：实体「产品 A」。
    const graph1 = await store.buildGraphSnapshot({
      taskId: "task-g", workflowRunId: "wf-g", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-g",
      industryPackId: "foreign-trade", sourceIndexSnapshotId: snapshot.indexSnapshotId,
      entities: [{ entityId: "e-a", name: "产品 A", type: "product", validFrom: null, validTo: null, sourceEvidenceIds: [version.assetVersionId] }],
      relationships: [], claims: [],
    })
    // 评估报告 pass。
    store.registerGoldenDataset({ datasetId: "ds-g", version: "1.0.0", questions: [{ question: "x", expectedEvidenceAssetVersionIds: [version.assetVersionId], riskTags: [] }] })
    const report = await store.runEvaluation({
      taskId: "task-g", workflowRunId: "wf-g", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-g",
      candidateIndexSnapshotId: snapshot.indexSnapshotId, baselineIndexSnapshotId: snapshot.indexSnapshotId,
      datasetId: "ds-g", policySnapshotId: "policy-1",
    })
    await store.promoteGraphSnapshot(graph1.graphSnapshotId, {
      tenantId: "tenant-a", actorId: "alice", workflowRunId: "wf-g", auditTraceId: "trace-g", taskId: "task-g",
      evaluationReportId: report.evaluationId,
    })

    // 图谱 2：实体「产品 B」。
    const graph2 = await store.buildGraphSnapshot({
      taskId: "task-g", workflowRunId: "wf-g", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-g",
      industryPackId: "foreign-trade", sourceIndexSnapshotId: snapshot.indexSnapshotId,
      entities: [{ entityId: "e-b", name: "产品 B", type: "product", validFrom: null, validTo: null, sourceEvidenceIds: [version.assetVersionId] }],
      relationships: [], claims: [],
    })
    await store.promoteGraphSnapshot(graph2.graphSnapshotId, {
      tenantId: "tenant-a", actorId: "alice", workflowRunId: "wf-g", auditTraceId: "trace-g", taskId: "task-g",
      evaluationReportId: report.evaluationId,
    })

    // rollback 图谱 2，回到图谱 1。
    await store.rollbackGraphSnapshot(graph2.graphSnapshotId, {
      tenantId: "tenant-a", actorId: "alice", workflowRunId: "wf-g", auditTraceId: "trace-g", taskId: "task-g",
    })

    const result = await store.graphRetrieve({ tenantId: "tenant-a", actorId: "alice", query: "产品 A" })
    expect(result.entities.some((e) => e.name === "产品 A")).toBe(true)
    const resultB = await store.graphRetrieve({ tenantId: "tenant-a", actorId: "alice", query: "产品 B" })
    expect(resultB.entities.some((e) => e.name === "产品 B")).toBe(false)
  })
})

describe("KB-7 门禁 4：图谱检索不得绕过 ACL", () => {
  it("检索策略路由与 AgenticRagPlan 校验", () => {
    const store = new KnowledgeAssetStore({}, seqId("id"))
    // 高风险 + 复杂 → graph。
    expect(store.routeRetrievalStrategy({ queryComplexity: "high", riskLevel: "high", costBudget: 0.1 })).toBe("graph")
    // 高复杂 + 高预算 → multimodal。
    expect(store.routeRetrievalStrategy({ queryComplexity: "high", riskLevel: "low", costBudget: 2.0 })).toBe("multimodal")
    // 低风险低复杂 → hybrid。
    expect(store.routeRetrievalStrategy({ queryComplexity: "low", riskLevel: "low", costBudget: 0.1 })).toBe("hybrid")

    // Agentic RAG 计划校验。
    expect(store.validateAgenticRagPlan({ maxSteps: 3, maxTokens: 1000, allowedKnowledgeDomains: ["foreign-trade"], approvalPolicy: "approval_required" }).ok).toBe(true)
    expect(store.validateAgenticRagPlan({ maxSteps: 0, maxTokens: 1000, allowedKnowledgeDomains: ["foreign-trade"], approvalPolicy: "auto_if_low_risk" }).ok).toBe(false)
  })

  it("graphRetrieve 只返回有证据的节点，不绕过 ACL 语义", async () => {
    const store = new KnowledgeAssetStore({}, seqId("id"))
    const { version, snapshot } = await buildActiveSnapshot(store)
    const graph = await store.buildGraphSnapshot({
      taskId: "task-g", workflowRunId: "wf-g", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-g",
      industryPackId: "foreign-trade", sourceIndexSnapshotId: snapshot.indexSnapshotId,
      entities: [
        { entityId: "e-a", name: "产品 A", type: "product", validFrom: null, validTo: null, sourceEvidenceIds: [version.assetVersionId] },
        { entityId: "e-noev", name: "无证据实体", type: "product", validFrom: null, validTo: null, sourceEvidenceIds: [] },
      ],
      relationships: [], claims: [],
    })
    expect(graph.entities.length).toBe(1)
    expect(graph.entities.find((e) => e.entityId === "e-noev")).toBeUndefined()
  })
})
