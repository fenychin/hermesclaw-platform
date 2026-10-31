/**
 * 知识库 Embedding Provider（P1 向量化基建）
 *
 * Z.AI embedding-3 真实向量化 + 本地确定性哈希 stub 双轨降级（AGENTS §9.4 降级范式）：
 * - ZHIPU_API_KEY 已配置且上游可用 → 调用真实 embedding API（mode="real"）
 * - Key 未配置 / 上游失败 / 超时 → 回落 hash stub（mode="fallback"），logger.warn 留痕，
 *   不写 AuditLog（配置型问题不污染审计链，与 §9.4 Tavily 降级约定一致）。
 *
 * 模型版本治理：向量落库时携带 modelVersion；查询时仅当「查询向量与库内向量的
 * modelVersion 一致」才启用向量检索，防止跨模型向量混算（维度与语义空间不同）。
 *
 * 三域归属：Industry Pack Layer（Enterprise Knowledge Pack）。
 * 复用 llm-provider.ts 的 ZHIPU_API_KEY / ZHIPU_BASE_URL 接入模式（UIRR 第 5 层）。
 */
import { embed as hashEmbed, EMBEDDING_MODEL_VERSION } from "./embedding"
import { logger } from "@/lib/logger"

/** 真实嵌入模型版本（Z.AI embedding-3，1024 维）。 */
export const REAL_EMBEDDING_MODEL_VERSION = "zai-embedding-3-v1"

/** 真实嵌入输出维度。knowledge_vectors 表 DDL 与此单源（见 vector-store.ts）。 */
export const REAL_EMBEDDING_DIM = 1024

/** 单批请求文本数上限（embedding-3 支持数组批量输入）。 */
const BATCH_SIZE = 16

/** 单文本输入截断（防超长输入 4xx；embedding 语义对长文前段最敏感）。 */
const MAX_INPUT_CHARS = 4000

/** 退避重试（首次请求 + 3 次退避）。 */
const RETRY_DELAYS_MS = [200, 800, 3200]

/** 批间限速间隔。 */
const BATCH_INTERVAL_MS = 50

/** 请求超时。 */
const REQUEST_TIMEOUT_MS = 15_000

export type EmbeddingMode = "real" | "fallback"

export interface EmbeddingBatchResult {
  vectors: number[][]
  /** 实际使用的模型版本（real → zai-embedding-3-v1；fallback → hash stub）。 */
  modelVersion: string
  mode: EmbeddingMode
}

function isPlaceholderKey(key: string | undefined): boolean {
  if (!key) return true
  const k = key.trim()
  if (k.length === 0) return true
  return k.startsWith("your-") || k.includes("placeholder") || k.toLowerCase() === "test"
}

/** 是否已配置真实 embedding Key（进程级判断，供部署自检/日志用）。 */
export function isRealEmbeddingConfigured(): boolean {
  return !isPlaceholderKey(process.env.ZHIPU_API_KEY)
}

export interface EmbeddingProviderOptions {
  baseUrl?: string
  apiKey?: string
  model?: string
  /** 测试注入 fetch（生产缺省全局 fetch）。 */
  fetchImpl?: typeof fetch
}

/**
 * Embedding Provider —— 永不 throw 的嵌入门面。
 *
 * 所有失败路径都降级为 hash stub（确定性、零外部依赖），调用方无需 try/catch；
 * 降级事实通过返回值 mode 与 logger.warn 暴露。
 */
export class EmbeddingProvider {
  private readonly baseUrl: string
  private readonly apiKey: string | undefined
  private readonly model: string
  private readonly fetchImpl: typeof fetch

  constructor(options: EmbeddingProviderOptions = {}) {
    this.baseUrl = (
      options.baseUrl ?? process.env.ZHIPU_BASE_URL ?? "https://open.bigmodel.cn/api/paas/v4"
    ).replace(/\/+$/, "")
    this.apiKey = options.apiKey ?? process.env.ZHIPU_API_KEY
    this.model = options.model ?? process.env.ZHIPU_EMBEDDING_MODEL ?? "embedding-3"
    this.fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args))
  }

  get realModeAvailable(): boolean {
    return !isPlaceholderKey(this.apiKey)
  }

  /**
   * 批量嵌入：优先真实 API（分批 + 退避重试），任何失败整体回落 hash stub。
   * 返回向量数量与输入文本数量严格一致。
   */
  async embedBatch(texts: string[]): Promise<EmbeddingBatchResult> {
    if (texts.length === 0) {
      return { vectors: [], modelVersion: EMBEDDING_MODEL_VERSION, mode: "fallback" }
    }
    if (this.realModeAvailable) {
      try {
        const vectors = await this.embedBatchReal(texts)
        return { vectors, modelVersion: REAL_EMBEDDING_MODEL_VERSION, mode: "real" }
      } catch (err) {
        logger.warn("[embedding-provider] 真实嵌入失败，回落 hash stub（mode=fallback）", {
          reason: err instanceof Error ? err.message : "未知错误",
          count: texts.length,
          model: this.model,
        })
      }
    }
    return {
      vectors: texts.map((t) => hashEmbed(t)),
      modelVersion: EMBEDDING_MODEL_VERSION,
      mode: "fallback",
    }
  }

  /** 单条查询嵌入（与 embedBatch 同一降级语义）。 */
  async embedQuery(text: string): Promise<EmbeddingBatchResult> {
    return this.embedBatch([text])
  }

  private async embedBatchReal(texts: string[]): Promise<number[][]> {
    const out: number[][] = []
    for (let i = 0; i < texts.length; i += BATCH_SIZE) {
      const batch = texts.slice(i, i + BATCH_SIZE).map((t) => t.slice(0, MAX_INPUT_CHARS))
      out.push(...(await this.callWithRetry(batch)))
      if (i + BATCH_SIZE < texts.length) {
        await sleep(BATCH_INTERVAL_MS)
      }
    }
    return out
  }

  private async callWithRetry(batch: string[]): Promise<number[][]> {
    let lastErr: unknown
    for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
      try {
        return await this.callEmbeddingApi(batch)
      } catch (err) {
        lastErr = err
        if (attempt < RETRY_DELAYS_MS.length) {
          await sleep(RETRY_DELAYS_MS[attempt])
        }
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error("embedding API 调用失败")
  }

  private async callEmbeddingApi(input: string[]): Promise<number[][]> {
    const res = await this.fetchImpl(`${this.baseUrl}/embeddings`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey ?? ""}`,
      },
      body: JSON.stringify({ model: this.model, input, dimensions: REAL_EMBEDDING_DIM }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (!res.ok) {
      throw new Error(`embedding API HTTP ${res.status}`)
    }
    const json = (await res.json()) as {
      data?: Array<{ embedding?: number[]; index?: number }>
    }
    const data = Array.isArray(json.data) ? [...json.data] : []
    data.sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    const vectors = data.map((d) => d.embedding ?? [])
    if (
      vectors.length !== input.length ||
      vectors.some((v) => v.length !== REAL_EMBEDDING_DIM)
    ) {
      throw new Error(
        `embedding API 返回维度/数量不符（期望 ${input.length}×${REAL_EMBEDDING_DIM}）`,
      )
    }
    return vectors
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
