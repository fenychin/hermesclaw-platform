/**
 * KB ↔ 1+N+1 桥接测试
 *
 * 验证知识检索能力桥接：entryRef 前缀解析、evidenceRef 格式、
 * executeKnowledgeRetrieval 的 grounded / insufficient_evidence 两条路径。
 * 使用内存 store 注入（零 Prisma 依赖），验证前向相关性（evidenceRefs 溯源到回执）。
 */
import { describe, it, expect } from "vitest"

import { KnowledgeAssetStore } from "../store"
import {
  isKnowledgeRetrieval,
  parseRetrievalQuery,
  knowledgeEvidenceRef,
  executeKnowledgeRetrieval,
  KNOWLEDGE_RETRIEVAL_PREFIX,
  KNOWLEDGE_EVIDENCE_TYPE,
} from "../harness-bridge"

function seqId(prefix: string) {
  let n = 0
  return { next() { n += 1; return `${prefix}-${n}` } }
}

/** 建立 active 知识资产（ingest + index + approve + promote）。 */
async function buildActiveAsset(store: KnowledgeAssetStore, title: string, content: string) {
  const { asset, version } = await store.ingest(
    {
      taskId: "task-kb",
      workflowRunId: "wf-kb",
      tenantId: "tenant-a",
      actor: { type: "user", id: "alice", roles: ["viewer"] },
      auditTraceId: "trace-kb",
      asset: {
        kind: "document",
        source: "upload",
        contentDigest: `sha256:${title}`,
        mimeType: "text/plain",
        title,
        businessDomain: "brand",
        sensitivity: "internal",
        retentionPolicyId: "rp-1",
      },
      accessPolicy: { aclVersion: "1.0.0", principals: ["alice"] },
      ingestPolicy: { requestedBy: "alice", scanProfile: "standard", publishMode: "approval_required" },
      content,
    },
    { actorId: "alice" },
  )
  const snapshot = await store.index(asset.assetId, {
    taskId: "task-kb", workflowRunId: "wf-kb", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-kb",
  })
  await store.evaluate(asset.assetId, {
    taskId: "task-kb", workflowRunId: "wf-kb", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-kb",
  })
  await store.approve(asset.assetId, {
    taskId: "task-kb", workflowRunId: "wf-kb", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-kb",
  })
  store.registerGoldenDataset({
    datasetId: "ds-kb", version: "1.0.0",
    questions: [{ question: "颜色", expectedEvidenceAssetVersionIds: [version.assetVersionId], riskTags: [] }],
  })
  const report = await store.runEvaluation({
    taskId: "task-kb", workflowRunId: "wf-kb", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-kb",
    candidateIndexSnapshotId: snapshot.indexSnapshotId, baselineIndexSnapshotId: snapshot.indexSnapshotId,
    datasetId: "ds-kb", policySnapshotId: "policy-1",
  })
  await store.promote(snapshot.indexSnapshotId, {
    taskId: "task-kb", workflowRunId: "wf-kb", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-kb",
    evaluationReportId: report.evaluationId, approvalId: "approval-1",
  })
  return { asset, version }
}

describe("KB ↔ 1+N+1 桥接：entryRef 前缀解析", () => {
  it("识别 knowledge:// 前缀", () => {
    expect(isKnowledgeRetrieval("knowledge://%E4%B8%BB")).toBe(true)
    expect(isKnowledgeRetrieval("industry-packs/foreign-trade/skills/x.yaml")).toBe(false)
  })

  it("解析 URL 编码查询文本", () => {
    expect(parseRetrievalQuery("knowledge://%E4%B8%BB%20CTA%20%E9%A2%9C%E8%89%B2")).toBe("主 CTA 颜色")
  })

  it("构建知识证据引用格式", () => {
    expect(knowledgeEvidenceRef("receipt-1")).toBe("knowledge:receipt-1")
    expect(KNOWLEDGE_EVIDENCE_TYPE).toBe("knowledge_evidence")
    expect(KNOWLEDGE_RETRIEVAL_PREFIX).toBe("knowledge://")
  })
})

describe("KB ↔ 1+N+1 桥接：executeKnowledgeRetrieval", () => {
  it("grounded：知识资产存在时返回 success + evidenceRefs 引用回执", async () => {
    const store = new KnowledgeAssetStore({}, seqId("id"))
    await buildActiveAsset(store, "品牌主色", "品牌主色 蓝色")

    const result = await executeKnowledgeRetrieval(
      { nodeId: "knowledge-node" },
      { workspaceId: "tenant-a", actorId: "alice" },
      { taskId: "task-plan", workflowRunId: "exec-1", policySnapshotVersion: "snap-1", query: "品牌主色" },
      store,
    )

    expect(result.status).toBe("success")
    expect(result.evidenceRefs.length).toBeGreaterThan(0)
    expect(result.evidenceRefs[0].startsWith("knowledge:")).toBe(true)
    // 前向相关性：output 含知识查询 ID 与证据回执 ID，可回溯到资产。
    expect(result.output.knowledgeQueryId).toBeTruthy()
    expect(result.output.evidenceReceiptId).toBeTruthy()
  })

  it("insufficient_evidence：空库时返回 failed + 诚实报告（不编造答案）", async () => {
    const store = new KnowledgeAssetStore({}, seqId("id"))

    const result = await executeKnowledgeRetrieval(
      { nodeId: "knowledge-node" },
      { workspaceId: "tenant-a", actorId: "alice" },
      { taskId: "task-plan", workflowRunId: "exec-1", policySnapshotVersion: "snap-1", query: "不存在的知识" },
      store,
    )

    expect(result.status).toBe("failed")
    expect(result.evidenceRefs).toHaveLength(0)
    expect(result.failureReason).toBe("insufficient_evidence")
  })
})

describe("KB ↔ 1+N+1 桥接：相关性闭环（后向）", () => {
  it("知识检索使用与 Plan 一致的 taskId/workflowRunId，可被后续 ActionReceipt 回溯", async () => {
    const store = new KnowledgeAssetStore({}, seqId("id"))
    await buildActiveAsset(store, "品牌主色", "品牌主色 蓝色")

    const planTaskId = "task-plan-123"
    const planWorkflowRunId = "exec-plan-456"

    const result = await executeKnowledgeRetrieval(
      { nodeId: "knowledge-node" },
      { workspaceId: "tenant-a", actorId: "alice" },
      { taskId: planTaskId, workflowRunId: planWorkflowRunId, policySnapshotVersion: "snap-1", query: "品牌主色" },
      store,
    )

    // 证据回执的 taskId/workflowRunId 与 Plan 一致（通过 store 查回执验证）。
    const receipt = store.getReceipt(result.output.evidenceReceiptId as string, "tenant-a")
    expect(receipt).toBeTruthy()
    expect(receipt!.taskId).toBe(planTaskId)
    expect(receipt!.workflowRunId).toBe(planWorkflowRunId)
  })
})
