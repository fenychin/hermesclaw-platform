/**
 * 确定性 embedding（本地 stub）与 token 化工具。
 *
 * KB-1 禁止调用真实外部 LLM。向量检索用本地确定性 hash embedding 占位，
 * 但保留 embeddingModelVersion 字段以治理留痕（CLAUDE §2.3 / ADR-037）。
 * 后续 KB-6 可在 shadow index 中替换为真实嵌入模型。
 */

/** 当前本地 embedding stub 版本。 */
export const EMBEDDING_MODEL_VERSION = "local-deterministic-hash-v1"

/** 向量维度（固定，便于余弦相似度）。 */
export const EMBEDDING_DIM = 128

/** 中文/英文混合的简单分词：按空白与常见标点切分。 */
export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[\s,，。.!！?？;；:：()（）\[\]【】"“”'‘’\-\n\t]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0)
}

/** 对 token 做 FNV-1a 32bit 哈希，映射到向量维度。 */
function fnv1a(str: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** 确定性向量：token 哈希桶累加后归一化。 */
export function embed(text: string): number[] {
  const vec = new Array<number>(EMBEDDING_DIM).fill(0)
  for (const tok of tokenize(text)) {
    const h = fnv1a(tok)
    vec[h % EMBEDDING_DIM] += 1
  }
  const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0))
  if (norm === 0) return vec
  return vec.map((v) => v / norm)
}

/** 余弦相似度（向量未归一化时也正确）。 */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) return 0
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  if (na === 0 || nb === 0) return 0
  return dot / (Math.sqrt(na) * Math.sqrt(nb))
}
