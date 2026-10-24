/**
 * Knowledge Graph Extraction —— LLM 实体/关系抽取（P4 图谱语义升级）
 *
 * 从 active 快照的可检索 chunk 中，经 DeepSeek（复用 llm-provider，禁建独立 HTTP 客户端）
 * 抽取实体与关系，落 store.buildGraphSnapshot 候选快照（promote 门禁不变）。
 *
 * 成本护栏：单次最多 10 个资产、每资产 3 个 chunk、每 chunk 1200 字符；
 * 降级约定（§9.4）：DeepSeek 未配置/调用失败 → 抛出带原因的错误，由路由返回 503，
 * 不产生半成品快照，不影响既有检索链路。
 */
import { callDeepSeekJson, isProviderAvailable } from "@/lib/server/llm-provider"
import { logger } from "@/lib/logger"
import { getKnowledgeStore, ensureKnowledgeRestored } from "./route-shared"
import type { GraphEntity, GraphRelationship, GraphClaim } from "./types"

/** 抽取护栏常量。 */
const MAX_ASSETS = 10
const CHUNKS_PER_ASSET = 3
const CHARS_PER_CHUNK = 1200
const MAX_ENTITIES = 30
const MAX_RELATIONSHIPS = 40

interface ExtractedEntity {
  name?: unknown
  type?: unknown
  evidenceDerivativeIds?: unknown
}

interface ExtractedRelationship {
  from?: unknown
  to?: unknown
  relType?: unknown
  evidenceDerivativeIds?: unknown
}

interface ExtractionLlmOutput {
  entities?: ExtractedEntity[]
  relationships?: ExtractedRelationship[]
}

export interface GraphExtractionResult {
  graphSnapshotId: string
  entityCount: number
  relationshipCount: number
  assetCount: number
}

export async function extractGraphSnapshot(
  workspaceId: string,
  actorId: string,
): Promise<GraphExtractionResult> {
  if (!isProviderAvailable("deepseek")) {
    throw new Error("DEEPSEEK_UNAVAILABLE: DeepSeek API Key 未配置，无法执行 LLM 实体抽取")
  }

  const store = getKnowledgeStore(workspaceId)
  await ensureKnowledgeRestored(workspaceId)

  const assets = store
    .listAssets(workspaceId)
    .filter((a) => a.status === "active" && a.activeVersionId)
    .sort((a, b) => b.title.length - a.title.length)
    .slice(0, MAX_ASSETS)

  if (assets.length === 0) {
    throw new Error("NO_ACTIVE_ASSETS: 无 active 资产可抽取（需先完成评估发布）")
  }

  const snapshotId = store.getActiveSnapshotId()
  if (!snapshotId) {
    throw new Error("NO_ACTIVE_SNAPSHOT: 无 active 索引快照")
  }

  // 组装抽取语料（资产 → chunk 文本，携带 derivativeId 供证据绑定）
  const corpus: string[] = []
  const seen = new Set<string>()
  for (const a of assets) {
    const chunks = (store.getAssetChunks(a.activeVersionId!, workspaceId) ?? [])
      .slice(0, CHUNKS_PER_ASSET)
    for (const c of chunks) {
      if (seen.has(c.derivativeId)) continue
      seen.add(c.derivativeId)
      corpus.push(`[asset=${a.title}｜derivativeId=${c.derivativeId}]\n${c.text.slice(0, CHARS_PER_CHUNK)}`)
    }
  }
  if (corpus.length === 0) {
    throw new Error("NO_CORPUS: active 资产无可检索文本")
  }

  const systemPrompt =
    "你是企业知识图谱抽取器。从给定知识文本中抽取实体与关系。" +
    "只输出 JSON，不输出任何其他文字。结构：" +
    '{"entities":[{"name":"...","type":"product|customer|term|policy|org|other","evidenceDerivativeIds":["..."]}],' +
    '"relationships":[{"from":"实体名","to":"实体名","relType":"belongs_to|references|constrains|related_to","evidenceDerivativeIds":["..."]}]}' +
    "evidenceDerivativeIds 必须来自语料中出现的 derivativeId。实体最多 30 个，关系最多 40 个。"

  const raw = (await callDeepSeekJson({
    systemPrompt,
    userPrompt: corpus.join("\n\n---\n\n").slice(0, 40_000),
    maxTokens: 4096,
    temperature: 0.2,
    timeoutMs: 90_000,
  })) as ExtractionLlmOutput

  const validDerivativeIds = seen
  const toEvidenceIds = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && validDerivativeIds.has(x)) : []

  const entities: GraphEntity[] = (Array.isArray(raw.entities) ? raw.entities : [])
    .slice(0, MAX_ENTITIES)
    .map((e, i) => ({
      entityId: `ge-${i + 1}`,
      name: typeof e.name === "string" ? e.name.slice(0, 120) : "",
      type: typeof e.type === "string" ? e.type.slice(0, 40) : "other",
      validFrom: null,
      validTo: null,
      sourceEvidenceIds: toEvidenceIds(e.evidenceDerivativeIds),
    }))
    .filter((e) => e.name && e.sourceEvidenceIds.length > 0)

  const entityNames = new Set(entities.map((e) => e.name))
  const relationships: GraphRelationship[] = (Array.isArray(raw.relationships) ? raw.relationships : [])
    .slice(0, MAX_RELATIONSHIPS)
    .map((r, i) => ({
      relationshipId: `gr-${i + 1}`,
      fromEntityId: typeof r.from === "string" ? r.from : "",
      toEntityId: typeof r.to === "string" ? r.to : "",
      type: typeof r.relType === "string" ? r.relType.slice(0, 40) : "related_to",
      validFrom: null,
      validTo: null,
      sourceEvidenceIds: toEvidenceIds(r.evidenceDerivativeIds),
    }))
    .filter((r) => entityNames.has(r.fromEntityId) && entityNames.has(r.toEntityId) && r.sourceEvidenceIds.length > 0)

  const claims: GraphClaim[] = []

  const snapshot = await store.buildGraphSnapshot({
    taskId: `task-graph-extract-${Date.now()}`,
    workflowRunId: `wfr-graph-extract-${Date.now()}`,
    tenantId: workspaceId,
    actorId,
    auditTraceId: `trace-graph-extract-${Date.now()}`,
    industryPackId: "enterprise-knowledge",
    sourceIndexSnapshotId: snapshotId,
    entities,
    relationships,
    claims,
  })

  // 审计：抽取结果落库留痕（store 的 knowledge.graph.build 之外，补 LLM 抽取语义）
  const { writeAuditLog } = await import("@/lib/server/audit")
  const { AuditAction } = await import("@orrix/agent-os/event-contracts")
  await writeAuditLog({
    actor: actorId,
    action: AuditAction.KNOWLEDGE_GRAPH_EXTRACT,
    targetType: "knowledge_graph_snapshot",
    targetId: snapshot.graphSnapshotId,
    riskLevel: "low",
    automationLevel: "L2",
    triggeredBy: "user",
    workspaceId,
    detail: `LLM 实体抽取完成：实体 ${entities.length}、关系 ${relationships.length}（资产 ${assets.length}）`,
    contextSnapshot: { sourceIndexSnapshotId: snapshotId, corpusChunks: corpus.length },
  }).catch((err) => {
    logger.warn("[graph-extraction] 审计写入失败", { error: err instanceof Error ? err.message : "未知" })
  })

  return {
    graphSnapshotId: snapshot.graphSnapshotId,
    entityCount: entities.length,
    relationshipCount: relationships.length,
    assetCount: assets.length,
  }
}
