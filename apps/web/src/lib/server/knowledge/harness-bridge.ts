/**
 * 知识检索能力桥接器（KB ↔ 1+N+1 蓝图）
 *
 * 把知识证据平面（Knowledge Evidence Plane）桥接进 Hermes Harness 执行链：
 * 知识检索作为一个 CAPABILITY 能力执行，产出的证据引用（evidenceRefs）进入
 * VALIDATOR 节点的 evidence 收敛（D2），形成「检索证据 → Hermes 决策」的前向链路。
 *
 * 三域归属：Industry Pack Layer（知识检索）+ Hermes（Harness 节点执行）。
 * 本模块是唯一的桥接点，harness-plan 纯逻辑层不直接 import knowledge（DI 边界）。
 *
 * 相关性逻辑（ADR-037 知识谱系闭环）：
 *   原始资产 → 派生物 → 索引快照 → 检索证据 → Hermes 决策 → OpenClaw 执行 → ActionReceipt
 * - 前向：evidenceRefs 引用 `knowledge:<receiptId>`，可回溯到知识资产（receipt → evidence → assetVersionId）。
 * - 后向：KnowledgeQueryEnvelope 使用与 HarnessPlan 相同的 taskId / workflowRunId，
 *   使后续 ACTION 节点的 ActionReceipt 能通过同一 taskId 回溯到本次检索证据。
 */
import type { HarnessNodeResultV1 } from "@orrix/agent-os/event-contracts"
import type { KnowledgeAssetStore } from "./store"

/** 知识检索能力的 entryRef 前缀约定（第 1 步：evidenceRef 格式约定）。 */
export const KNOWLEDGE_RETRIEVAL_PREFIX = "knowledge://"

/** 知识证据的 evidenceRef 类型标识（VALIDATOR 证据收敛消费此类型）。 */
export const KNOWLEDGE_EVIDENCE_TYPE = "knowledge_evidence"

/**
 * evidenceRef 格式约定（第 1 步）：
 * - `skill:${skillId}@${version}` — CAPABILITY 技能执行证据（既有）
 * - `<receiptId>`（裸）— ACTION 外部动作回执（既有）
 * - `knowledge:${receiptId}` — 知识检索证据回执（新增）
 */

/** 判断 entryRef 是否为知识检索能力。 */
export function isKnowledgeRetrieval(entryRef: string): boolean {
  return entryRef.startsWith(KNOWLEDGE_RETRIEVAL_PREFIX)
}

/** 解析知识检索查询文本（entryRef 形如 knowledge://<url-encoded-query>）。 */
export function parseRetrievalQuery(entryRef: string): string {
  try {
    return decodeURIComponent(entryRef.slice(KNOWLEDGE_RETRIEVAL_PREFIX.length))
  } catch {
    return entryRef.slice(KNOWLEDGE_RETRIEVAL_PREFIX.length)
  }
}

/** 构建知识证据 evidenceRef。 */
export function knowledgeEvidenceRef(receiptId: string): string {
  return `knowledge:${receiptId}`
}

/** 知识检索执行的依赖（由编排层注入，保证 taskId/workflowRunId 与 Plan 一致）。 */
export interface KnowledgeRetrievalDeps {
  taskId: string
  workflowRunId: string
  policySnapshotVersion: string
  query: string
}

/**
 * 执行知识检索能力（第 3 步）。
 *
 * 调用知识中心 query，把 KnowledgeAnswerWithEvidence 映射为 HarnessNodeResultV1，
 * evidenceRefs 引用知识证据回执 receiptId。grounded 时为 success，其余（证据不足/
 * 访问拒绝/需审批/服务降级）为 failed，failureReason 承载 answerStatus（不编造答案）。
 *
 * @param store 可选注入（测试用内存 store）；缺省走生产单例 getKnowledgeStore。
 */
export async function executeKnowledgeRetrieval(
  node: { nodeId: string },
  ctx: { workspaceId: string; actorId: string },
  deps: KnowledgeRetrievalDeps,
  store?: KnowledgeAssetStore,
): Promise<HarnessNodeResultV1> {
  let s: KnowledgeAssetStore
  if (store) {
    s = store
  } else {
    // 生产单例路径：await restore，避免冷启动「restore 未完成 → 空态 → degraded」竞态。
    const shared = await import("./route-shared")
    s = shared.getKnowledgeStore(ctx.workspaceId)
    await shared.ensureKnowledgeRestored(ctx.workspaceId)
  }

  const result = await s.query({
    taskId: deps.taskId,
    workflowRunId: deps.workflowRunId,
    tenantId: ctx.workspaceId,
    actor: { type: "user", id: ctx.actorId, roles: ["viewer"] },
    auditTraceId: `trace-${deps.taskId}`,
    policySnapshotId: deps.policySnapshotVersion,
    query: deps.query,
    purpose: "planning_evidence",
    retrievalMode: "hybrid",
    evidenceRequirement: {
      minCitations: 1,
      freshnessPolicy: "prefer_latest",
      allowUnverifiedSources: false,
    },
    governance: { riskLevel: "low", approvalStatus: "not_required" },
  })

  const grounded = result.answerStatus === "grounded"
  return {
    nodeId: node.nodeId,
    status: grounded ? "success" : "failed",
    output: {
      knowledgeQueryId: result.knowledgeQueryId,
      answerStatus: result.answerStatus,
      evidenceCount: result.evidence.length,
      retrievalConfidence: result.retrievalConfidence,
      evidenceReceiptId: result.receipt.receiptId,
    },
    evidenceRefs: grounded ? [knowledgeEvidenceRef(result.receipt.receiptId)] : [],
    metrics: {
      retrievalConfidence: result.retrievalConfidence,
      evidenceCount: result.evidence.length,
    },
    failureReason: grounded ? null : result.answerStatus,
  }
}
