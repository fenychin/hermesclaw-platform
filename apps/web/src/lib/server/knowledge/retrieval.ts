/**
 * Hybrid Retrieval —— 关键词 + 向量混合检索与确定性 re-rank 融合。
 *
 * 约束（ADR-037 / KB-1）：
 * - 查询时先 ACL 过滤（由 store 层先筛出 allowed derivativeId 集合），再检索。
 * - 关键词检索用简化倒排索引；向量检索用本地确定性 embedding。
 * - re-rank 用确定性 score 融合，记录 rankingPolicyVersion。
 * - 检索结果永远是「不可信输入」，不得直接标记为已批准知识。
 */
import {
  embed,
  cosineSimilarity,
  tokenize,
  EMBEDDING_DIM,
} from "./embedding"
import type {
  KnowledgeDerivative,
  KnowledgeIndexSnapshot,
} from "./types"

/** re-rank 策略版本。 */
export const RANKING_POLICY_VERSION = "deterministic-bm25-cosine-fusion-v1"

/** 分块策略版本（KB-1：按段落/空行切分）。 */
export const CHUNKING_POLICY_VERSION = "paragraph-split-v1"

/** 页感知分块：单页超长文本的子块切分长度（子块共享同一 page locator）。 */
export const PAGE_SUBCHUNK_CHARS = 2000

export interface RetrievalCandidate {
  derivativeId: string
  /** 关键词得分（0-1，命中 token 比例）。 */
  keywordScore: number
  /** 向量余弦相似度（0-1）。 */
  vectorScore: number
  /** 融合得分（0-1）。 */
  fusedScore: number
}

/**
 * 把文本按空行/段落切分为 chunk。
 * 返回派生物列表（不含 store 持久化，仅产 chunk 结构）。
 */
export function chunkText(
  text: string,
  assetVersionId: string,
  tenantId: string,
  aclVersion: string,
  principals: string[],
  sensitivity: KnowledgeDerivative["sensitivity"],
  sourceDigest: string,
): KnowledgeDerivative[] {
  const paragraphs = text
    .split(/\n{2,}|\r\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0)

  // 若整篇无空行分隔，按固定长度兜底切分，保证至少有 chunk。
  const units =
    paragraphs.length > 0
      ? paragraphs
      : text.match(/[\s\S]{1,500}/g)?.map((s) => s.trim()) ?? [text]

  return units.map((p, i) => ({
    derivativeId: `${assetVersionId}-chunk-${i + 1}`,
    assetVersionId,
    tenantId,
    kind: "chunk" as const,
    index: i + 1,
    text: p,
    aclVersion,
    principals,
    sensitivity,
    sourceDigest,
    locator: { type: "paragraph" as const, paragraph: `${i + 1}` },
  }))
}

/**
 * 页感知分块（P2 底稿溯源）：每页一个 chunk，locator 携带真实页码（type=page）。
 * 超长页按 PAGE_SUBCHUNK_CHARS 兜底切分，子块共享同一页 locator；
 * 空白页跳过；derivativeId 全局自增保证同一输入确定性可重建。
 */
export function chunkPages(
  pageTexts: Array<{ page: number; text: string }>,
  assetVersionId: string,
  tenantId: string,
  aclVersion: string,
  principals: string[],
  sensitivity: KnowledgeDerivative["sensitivity"],
  sourceDigest: string,
): KnowledgeDerivative[] {
  const chunks: KnowledgeDerivative[] = []
  let i = 0
  for (const { page, text } of pageTexts) {
    const trimmed = text.trim()
    if (!trimmed) continue
    const pieces =
      trimmed.length <= PAGE_SUBCHUNK_CHARS
        ? [trimmed]
        : (trimmed.match(new RegExp(`[\\s\\S]{1,${PAGE_SUBCHUNK_CHARS}}`, "g")) ?? [trimmed])
    for (const piece of pieces) {
      i += 1
      chunks.push({
        derivativeId: `${assetVersionId}-chunk-${i}`,
        assetVersionId,
        tenantId,
        kind: "chunk" as const,
        index: i,
        text: piece,
        aclVersion,
        principals,
        sensitivity,
        sourceDigest,
        locator: { type: "page" as const, page },
      })
    }
  }
  return chunks
}

/** 构建倒排索引：token → derivativeId 集合。 */
export function buildInvertedIndex(
  chunks: KnowledgeDerivative[],
): Map<string, Set<string>> {
  const inverted = new Map<string, Set<string>>()
  for (const c of chunks) {
    for (const tok of tokenize(c.text)) {
      let set = inverted.get(tok)
      if (!set) {
        set = new Set()
        inverted.set(tok, set)
      }
      set.add(c.derivativeId)
    }
  }
  return inverted
}

/**
 * 混合检索：在 allowedDerivativeIds（ACL 过滤后的白名单）内做关键词 + 向量检索。
 * 返回候选列表（未 re-rank 前先按融合分排序）。
 *
 * realVectorScores（P1 向量化基建）：外部真实向量检索（pgvector）的分数映射。
 * 提供且非空时，向量分全部取自该映射（不再计算 hash stub 余弦），防止跨模型
 * 向量混算；缺省时保持确定性 hash stub 行为（测试基线不变）。
 */
export function hybridRetrieve(
  snapshot: KnowledgeIndexSnapshot,
  chunksById: Map<string, KnowledgeDerivative>,
  query: string,
  allowedDerivativeIds: Set<string>,
  topK: number,
  realVectorScores?: Map<string, number>,
): RetrievalCandidate[] {
  const queryTokens = tokenize(query)
  const useRealVectors = realVectorScores !== undefined && realVectorScores.size > 0
  const queryVec = useRealVectors ? null : embed(query)

  const candidates = new Map<string, RetrievalCandidate>()

  // 关键词检索（倒排索引，仅限白名单）
  const keywordHits = new Map<string, number>()
  for (const tok of queryTokens) {
    const set = snapshot.inverted.get(tok)
    if (!set) continue
    for (const id of set) {
      if (!allowedDerivativeIds.has(id)) continue
      keywordHits.set(id, (keywordHits.get(id) ?? 0) + 1)
    }
  }
  const maxKeywordHits =
    queryTokens.length > 0
      ? Math.max(1, ...keywordHits.values(), 1)
      : 1

  for (const [id, hits] of keywordHits) {
    const c = chunksById.get(id)
    if (!c) continue
    const vectorScore = useRealVectors
      ? (realVectorScores!.get(id) ?? 0)
      : cosineSimilarity(queryVec!, embed(c.text))
    const keywordScore = hits / maxKeywordHits
    candidates.set(id, {
      derivativeId: id,
      keywordScore,
      vectorScore,
      fusedScore: 0,
    })
  }

  // 向量检索（兜底：关键词零命中时仍能召回语义相近 chunk，仅限白名单）。
  // 真实向量模式：从外部分数映射补充纯向量命中；hash 模式：内存余弦兜底。
  if (useRealVectors) {
    for (const [id, score] of realVectorScores!) {
      if (candidates.has(id)) continue
      if (!allowedDerivativeIds.has(id)) continue
      if (score > 0) {
        candidates.set(id, {
          derivativeId: id,
          keywordScore: 0,
          vectorScore: score,
          fusedScore: 0,
        })
      }
    }
  } else {
    for (const id of allowedDerivativeIds) {
      const c = chunksById.get(id)
      if (!c || candidates.has(id)) continue
      const vec = embed(c.text)
      const vectorScore = cosineSimilarity(queryVec!, vec)
      if (vectorScore > 0) {
        candidates.set(id, {
          derivativeId: id,
          keywordScore: 0,
          vectorScore,
          fusedScore: 0,
        })
      }
    }
  }

  // 确定性融合：0.6 关键词 + 0.4 向量
  const fused = [...candidates.values()].map((c) => ({
    ...c,
    fusedScore: 0.6 * c.keywordScore + 0.4 * c.vectorScore,
  }))

  fused.sort((a, b) => b.fusedScore - a.fusedScore || b.vectorScore - a.vectorScore)
  return fused.slice(0, topK)
}

export { EMBEDDING_DIM }
