/**
 * KnowledgeVectorStore —— pgvector 向量持久化与检索 DAO（P1 向量化基建）
 *
 * 设计决策（为什么运行时自愈而非迁移链建表）：
 * - 本地 dev 使用 embedded-postgres（不带 pgvector 扩展二进制），迁移链内
 *   `CREATE EXTENSION vector` 会在无 pgvector 环境阻断 `prisma migrate deploy`；
 * - prisma/migrations/README-baseline.md 记录过全量快照基线重放失败的教训，
 *   带扩展依赖的 DDL 进迁移链会放大该风险；
 * - 因此表结构由本模块在首次使用时幂等自愈（CREATE EXTENSION / TABLE / INDEX
 *   全部 IF NOT EXISTS），失败则进程级降级 available=false，检索回落内存
 *   hash stub，服务不中断。生产环境运维只需（可选）预执行一次超级用户
 *   `CREATE EXTENSION IF NOT EXISTS vector` 即可获得 HNSW 加速。
 *
 * 三域归属：Governance（数据持久化）+ Industry Pack Layer（知识向量）。
 * 复杂类型约束：Prisma 7 无 vector 原生类型，读写全部走 raw SQL。
 */
import { Prisma, type PrismaClient } from "@/generated/prisma-v3/client"
import { logger } from "@/lib/logger"
import { REAL_EMBEDDING_DIM } from "./embedding-provider"

export interface KnowledgeVectorUpsert {
  derivativeId: string
  assetVersionId: string
  tenantId: string
  modelVersion: string
  dims: number
  embedding: number[]
}

export interface VectorSearchHit {
  derivativeId: string
  /** 余弦相似度（已由 SQL 归一为 1 - <=> 距离，调用方负责 clamp 到 0-1）。 */
  score: number
}

export interface VectorSearchParams {
  tenantId: string
  modelVersion: string
  queryVector: number[]
  /** ACL 白名单（检索严格限定在授权派生集合内，与 store.query 的 ACL 先行一致）。 */
  allowedDerivativeIds: string[]
  topK: number
}

/** IN 子句单批参数上限（远低于 Postgres 65535 参数上限，防超长白名单）。 */
const IN_BATCH_SIZE = 500

/** pgvector 文本字面量：'[0.1,0.2,...]'。 */
function toVectorLiteral(vector: number[]): string {
  return `[${vector.map((n) => (Number.isFinite(n) ? n : 0)).join(",")}]`
}

export class KnowledgeVectorStore {
  private readonly prisma: PrismaClient
  private schemaState: "unknown" | "ready" | "unavailable" = "unknown"
  private schemaPromise: Promise<boolean> | null = null

  constructor(deps: { prisma: PrismaClient }) {
    this.prisma = deps.prisma
  }

  /**
   * 幂等 ensure：CREATE EXTENSION + 建表 + 索引。结果进程级缓存：
   * ready → 后续零开销；unavailable → 本进程内不再重试（避免每次查询打 DB）。
   */
  async ensureSchema(): Promise<boolean> {
    if (this.schemaState === "ready") return true
    if (this.schemaState === "unavailable") return false
    if (!this.schemaPromise) {
      this.schemaPromise = this.doEnsureSchema()
        .then((ok) => {
          this.schemaState = ok ? "ready" : "unavailable"
          if (!ok) {
            logger.warn("[knowledge-vector] pgvector 不可用，向量持久化与检索降级为 hash stub（进程级）")
          }
          return ok
        })
        .finally(() => {
          this.schemaPromise = null
        })
    }
    return this.schemaPromise
  }

  private async doEnsureSchema(): Promise<boolean> {
    try {
      // 扩展安装需要超级用户或相应权限；无权限/无二进制时失败 → 降级。
      await this.prisma.$executeRawUnsafe(`CREATE EXTENSION IF NOT EXISTS vector`)
    } catch (err) {
      logger.warn("[knowledge-vector] CREATE EXTENSION vector 失败", {
        reason: err instanceof Error ? err.message : "未知错误",
      })
      return false
    }
    try {
      await this.prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS "knowledge_vectors" (
          "id" TEXT NOT NULL,
          "derivativeId" TEXT NOT NULL,
          "assetVersionId" TEXT NOT NULL,
          "tenantId" TEXT NOT NULL,
          "modelVersion" TEXT NOT NULL,
          "dims" INTEGER NOT NULL,
          "embedding" vector(${REAL_EMBEDDING_DIM}) NOT NULL,
          "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT "knowledge_vectors_pkey" PRIMARY KEY ("id")
        )
      `)
      await this.prisma.$executeRawUnsafe(
        `CREATE UNIQUE INDEX IF NOT EXISTS "knowledge_vectors_derivativeId_key" ON "knowledge_vectors"("derivativeId")`,
      )
      await this.prisma.$executeRawUnsafe(
        `CREATE INDEX IF NOT EXISTS "knowledge_vectors_tenant_model_idx" ON "knowledge_vectors"("tenantId", "modelVersion")`,
      )
      await this.prisma.$executeRawUnsafe(
        `CREATE INDEX IF NOT EXISTS "knowledge_vectors_asset_version_idx" ON "knowledge_vectors"("assetVersionId")`,
      )
      await this.prisma.$executeRawUnsafe(
        `CREATE INDEX IF NOT EXISTS "knowledge_vectors_embedding_hnsw_idx" ON "knowledge_vectors" USING hnsw ("embedding" vector_cosine_ops)`,
      )
      return true
    } catch (err) {
      logger.warn("[knowledge-vector] knowledge_vectors 建表/索引失败", {
        reason: err instanceof Error ? err.message : "未知错误",
      })
      return false
    }
  }

  /** pgvector 是否就绪（供部署自检与查询前置判断）。 */
  async isAvailable(): Promise<boolean> {
    return this.ensureSchema()
  }

  /**
   * 整版本替换向量：先删后插（derivativeId 随 chunk 数量变化，防陈旧残留）。
   * 单事务保证原子性；抛错由调用方（store）捕获降级。
   */
  async replaceVersionVectors(
    assetVersionId: string,
    items: KnowledgeVectorUpsert[],
  ): Promise<void> {
    if (!(await this.ensureSchema())) return
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(
        `DELETE FROM "knowledge_vectors" WHERE "assetVersionId" = $1`,
        assetVersionId,
      )
      for (const item of items) {
        await tx.$executeRawUnsafe(
          `INSERT INTO "knowledge_vectors"
             ("id", "derivativeId", "assetVersionId", "tenantId", "modelVersion", "dims", "embedding")
           VALUES ($1, $2, $3, $4, $5, $6, $7::vector)
           ON CONFLICT ("derivativeId") DO UPDATE SET
             "assetVersionId" = EXCLUDED."assetVersionId",
             "tenantId" = EXCLUDED."tenantId",
             "modelVersion" = EXCLUDED."modelVersion",
             "dims" = EXCLUDED."dims",
             "embedding" = EXCLUDED."embedding"`,
          crypto.randomUUID(),
          item.derivativeId,
          item.assetVersionId,
          item.tenantId,
          item.modelVersion,
          item.dims,
          toVectorLiteral(item.embedding),
        )
      }
    })
  }

  /** 库内是否已有指定模型版本的向量（决定查询是否启用向量路）。 */
  async hasVectorsForModel(tenantId: string, modelVersion: string): Promise<boolean> {
    if (!(await this.ensureSchema())) return false
    try {
      const rows = await this.prisma.$queryRaw<Array<{ n: bigint }>>`
        SELECT COUNT(*)::int AS n
        FROM "knowledge_vectors"
        WHERE "tenantId" = ${tenantId} AND "modelVersion" = ${modelVersion}
      `
      return (rows[0]?.n ?? 0) > 0
    } catch (err) {
      logger.warn("[knowledge-vector] 向量存在性查询失败", {
        reason: err instanceof Error ? err.message : "未知错误",
      })
      return false
    }
  }

  /**
   * 相似度检索：余弦相似度排序，严格限定 tenantId + modelVersion + ACL 白名单。
   * 白名单分批 IN 查询后合并，任何失败返回空数组（调用方回落 hash stub）。
   */
  async searchSimilar(params: VectorSearchParams): Promise<VectorSearchHit[]> {
    if (!(await this.ensureSchema())) return []
    if (params.allowedDerivativeIds.length === 0) return []
    const vecLiteral = toVectorLiteral(params.queryVector)
    const batches: string[][] = []
    for (let i = 0; i < params.allowedDerivativeIds.length; i += IN_BATCH_SIZE) {
      batches.push(params.allowedDerivativeIds.slice(i, i + IN_BATCH_SIZE))
    }
    const merged: VectorSearchHit[] = []
    try {
      for (const batch of batches) {
        const rows = await this.prisma.$queryRaw<Array<{ derivativeId: string; score: number }>>`
          SELECT "derivativeId", 1 - ("embedding" <=> ${vecLiteral}::vector) AS score
          FROM "knowledge_vectors"
          WHERE "tenantId" = ${params.tenantId}
            AND "modelVersion" = ${params.modelVersion}
            AND "derivativeId" IN (${Prisma.join(batch)})
          ORDER BY "embedding" <=> ${vecLiteral}::vector
          LIMIT ${params.topK}
        `
        for (const row of rows) {
          merged.push({ derivativeId: row.derivativeId, score: Number(row.score) })
        }
      }
    } catch (err) {
      logger.warn("[knowledge-vector] 向量检索失败，本次查询回落 hash stub", {
        reason: err instanceof Error ? err.message : "未知错误",
      })
      return []
    }
    merged.sort((a, b) => b.score - a.score)
    return merged.slice(0, params.topK)
  }
}
