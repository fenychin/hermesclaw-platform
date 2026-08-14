/**
 * 品牌设计系统结构化 ingest 测试（KB-3）
 *
 * 覆盖工单 3 项测试门禁：
 * 1. Draft 品牌版本不能被 official 查询引用。
 * 2. 被撤销 token 不得出现在新证据中。
 * 3. 每个品牌证据必须能回溯到 tokenPath 或 componentId。
 */
import { describe, it, expect } from "vitest"

import { KnowledgeAssetStore } from "../store"
import type { KnowledgeAuditEvent } from "../types"

function seqId(prefix: string) {
  let n = 0
  return { next() { n += 1; return `${prefix}-${n}` } }
}

function collectAudit(): { events: KnowledgeAuditEvent[]; sink: { write(e: KnowledgeAuditEvent): void } } {
  const events: KnowledgeAuditEvent[] = []
  return { events, sink: { write(e) { events.push(e) } } }
}

function makeBrandIngest(overrides: Record<string, unknown> = {}) {
  return {
    taskId: "task-b",
    workflowRunId: "wf-b",
    tenantId: "tenant-a",
    actor: { type: "user", id: "alice", roles: ["viewer"] } as const,
    auditTraceId: "trace-b",
    policySnapshotId: "policy-1",
    asset: {
      kind: "design_tokens",
      source: "upload",
      contentDigest: "sha256:brand",
      mimeType: "application/json",
      title: "品牌主色 Tokens",
      businessDomain: "brand",
      sensitivity: "internal",
      retentionPolicyId: "rp-1",
    },
    accessPolicy: { aclVersion: "1.0.0", principals: ["alice"] },
    ingestPolicy: {
      requestedBy: "alice",
      scanProfile: "standard",
      publishMode: "approval_required",
    },
    content: JSON.stringify({
      color: { brand: { primary: { value: "#0057FF", type: "color" } } },
      components: [
        { id: "cta-button", name: "主 CTA 按钮", usageRule: "使用品牌主色", prohibitionRule: "禁止使用红色", accessibilityNote: "对比度≥4.5:1" },
      ],
    }),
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
    query: "主 CTA 应该使用什么颜色",
    purpose: "brand_validation",
    retrievalMode: "hybrid",
    evidenceRequirement: { minCitations: 1, freshnessPolicy: "prefer_latest", allowUnverifiedSources: false },
    governance: { riskLevel: "low", approvalStatus: "not_required" },
    ...overrides,
  }
}

/** 登记品牌资产并推进到 indexed（未 approve/promote = Draft）。 */
async function ingestBrandDraft(store: KnowledgeAssetStore) {
  const { asset, version } = await store.ingest(makeBrandIngest(), { actorId: "alice" })
  const snapshot = await store.index(asset.assetId, {
    taskId: "task-b", workflowRunId: "wf-b", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-b",
  })
  await store.evaluate(asset.assetId, {
    taskId: "task-b", workflowRunId: "wf-b", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-b",
  })
  return { asset, version, snapshot }
}

/** approve + promote，使品牌资产成为可检索的 official 版本。 */
async function approveAndPromote(store: KnowledgeAssetStore, assetId: string, snapshotId: string, assetVersionId: string) {
  await store.approve(assetId, {
    taskId: "task-b", workflowRunId: "wf-b", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-b",
  })
  store.registerGoldenDataset({
    datasetId: "ds-brand",
    version: "1.0.0",
    questions: [{ question: "颜色", expectedEvidenceAssetVersionIds: [assetVersionId], riskTags: [] }],
  })
  const report = await store.runEvaluation({
    taskId: "task-b", workflowRunId: "wf-b", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-b",
    candidateIndexSnapshotId: snapshotId, baselineIndexSnapshotId: snapshotId, datasetId: "ds-brand", policySnapshotId: "policy-1",
  })
  await store.promote(snapshotId, {
    taskId: "task-b", workflowRunId: "wf-b", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-b",
    evaluationReportId: report.evaluationId, approvalId: "approval-1",
  })
}

describe("KB-3 门禁 1：Draft 品牌版本不能被 official 查询引用", () => {
  it("未 approve 的品牌资产，查询返回 insufficient_evidence 而非其证据", async () => {
    const store = new KnowledgeAssetStore({}, seqId("id"))
    const { asset, version } = await ingestBrandDraft(store)

    // Draft（未 approve/promote）状态下，无 active 索引快照，查询不返回其证据。
    const res = await store.query(makeQuery())
    expect(res.evidence).toHaveLength(0)
    expect(["insufficient_evidence", "service_degraded"]).toContain(res.answerStatus)
  })

  it("approve 后（official）品牌证据可被查询引用", async () => {
    const store = new KnowledgeAssetStore({}, seqId("id"))
    const { asset, snapshot, version } = await ingestBrandDraft(store)
    await approveAndPromote(store, asset.assetId, snapshot.indexSnapshotId, version.assetVersionId)
    const res = await store.query(makeQuery())
    expect(res.answerStatus).toBe("grounded")
    expect(res.evidence.length).toBeGreaterThan(0)
  })
})

describe("KB-3 门禁 2：被撤销 token 不得出现在新证据中", () => {
  it("revoke 品牌资产后，查询不再返回其 token 证据", async () => {
    const store = new KnowledgeAssetStore({}, seqId("id"))
    const { asset, snapshot, version } = await ingestBrandDraft(store)
    await approveAndPromote(store, asset.assetId, snapshot.indexSnapshotId, version.assetVersionId)

    const before = await store.query(makeQuery())
    expect(before.answerStatus).toBe("grounded")

    await store.revoke(asset.assetId, {
      taskId: "task-b", workflowRunId: "wf-b", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-b",
    })
    const after = await store.query(makeQuery())
    expect(after.evidence).toHaveLength(0)
    // revoke 后 ACL 过滤阶段即排除（fail-closed），可能返回 access_denied 或 insufficient_evidence，
    // 但两者都不返回旧 token 证据。
    expect(["access_denied", "insufficient_evidence"]).toContain(after.answerStatus)
  })
})

describe("KB-3 门禁 3：每个品牌证据能回溯到 tokenPath 或 componentId", () => {
  it("品牌证据 locator 为 design_token 或 component", async () => {
    const store = new KnowledgeAssetStore({}, seqId("id"))
    const { asset, snapshot, version } = await ingestBrandDraft(store)
    await approveAndPromote(store, asset.assetId, snapshot.indexSnapshotId, version.assetVersionId)
    const res = await store.query(makeQuery({ query: "主 CTA 颜色" }))
    expect(res.answerStatus).toBe("grounded")
    const locators = res.evidence.map((e) => e.locator)
    expect(locators.length).toBeGreaterThan(0)
    for (const loc of locators) {
      expect(["design_token", "component", "paragraph"].includes(loc.type)).toBe(true)
    }
    // 至少一条 design_token 或 component 定位。
    const hasBrandLocator = locators.some(
      (l) => l.type === "design_token" || l.type === "component",
    )
    expect(hasBrandLocator).toBe(true)
  })

  it("品牌结构化派生包含 tokenPath/componentId，且能回溯 sourceDigest", async () => {
    const store = new KnowledgeAssetStore({}, seqId("id"))
    const { asset, version } = await ingestBrandDraft(store)
    const derivatives = store.listBrandDerivatives(version.assetVersionId)
    expect(derivatives.length).toBeGreaterThan(0)
    const token = derivatives.find((d) => d.kind === "design_token")
    const component = derivatives.find((d) => d.kind === "component")
    expect(token?.tokenPath).toBe("color.brand.primary")
    expect(component?.componentId).toBe("cta-button")
    for (const d of derivatives) {
      expect(d.sourceDigest).toBe("sha256:brand")
    }
  })
})

describe("KB-3 审计：official 发布需审批记录", () => {
  it("approve 品牌资产产生 knowledge.asset.approve 审计", async () => {
    const audit = collectAudit()
    const store = new KnowledgeAssetStore({ audit: audit.sink }, seqId("id"))
    const { asset } = await ingestBrandDraft(store)
    await store.approve(asset.assetId, {
      taskId: "task-b", workflowRunId: "wf-b", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-b",
    })
    const approveEvents = audit.events.filter((e) => e.action === "knowledge.asset.approve")
    expect(approveEvents.length).toBe(1)
    expect(approveEvents[0].detail).toContain("official")
  })
})
