/**
 * 确定性 embedding（本地 stub）与 token 化工具。
 *
 * KB-1 禁止调用真实外部 LLM。向量检索用本地确定性 hash embedding 占位，
 * 但保留 embeddingModelVersion 字段以治理留痕（CLAUDE §2.3 / ADR-037）。
 * 后续 KB-6 可在 shadow index 中替换为真实嵌入模型。
 */

/** 当前本地 embedding stub 版本。v2：中文 CJK 段引入 bigram 切分，向量随之变化。 */
export const EMBEDDING_MODEL_VERSION = "local-deterministic-hash-v2"

/** 向量维度（固定，便于余弦相似度）。 */
export const EMBEDDING_DIM = 128

/**
 * 中文/英文混合分词：按空白与常见标点切分后，连续 CJK 段再切为二元组（bigram）。
 *
 * 中文没有空格分隔，若整句保持为单个 token，查询将永远无法命中内容
 * （如查询「无理由退货政策」无法命中内容「天无理由退货」）。
 * bigram 是确定性、零外部依赖的中文对齐方案；KB-6 替换真实嵌入模型时可整体重构。
 */
export function tokenize(text: string): string[] {
  const raw = text
    .toLowerCase()
    .split(/[\s,，。.!！?？;；:：()（）\[\]【】"“”'‘’\-\n\t]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0)

  const tokens: string[] = []
  for (const t of raw) {
    // 拆出连续 CJK 段；非 CJK 部分（英文/数字）保持整词
    const parts = t.split(/([\u4e00-\u9fff]+)/)
    for (const p of parts) {
      if (!p) continue
      if (/^[\u4e00-\u9fff]+$/.test(p)) {
        if (p.length === 1) {
          tokens.push(p)
        } else {
          for (let i = 0; i + 1 < p.length; i++) tokens.push(p.slice(i, i + 2))
        }
      } else {
        tokens.push(p)
      }
    }
  }
  return tokens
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
