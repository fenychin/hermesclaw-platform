/**
 * foreign-trade 包独立 Prisma Client（ADR-041 / B3.1）
 *
 * 数据库 schema：pack_foreign_trade（由包安装器执行迁移 SQL 创建）
 * 生成产物：industry-packs/foreign-trade/generated/prisma（pnpm packs:generate）
 *
 * 约束：
 *   - 本 Client 只包含包拥有的 3 张表（inquiries / quotations / exchange_rates）；
 *   - 不包含 Workspace 外键（禁止指向底座 public schema）；
 *   - 由宿主在调用 pack-runtime operation 时注入到 PackRuntimeContext.db。
 */
import { PrismaClient } from "../generated/prisma/client"
import { PrismaPg } from "@prisma/adapter-pg"
import { Pool } from "pg"

let cached: PrismaClient | null = null

/** 创建（或复用进程内单例）包数据库客户端。 */
export function createPackDb(): PrismaClient {
  if (cached) return cached

  const connectionString = process.env["DATABASE_URL"]
  if (!connectionString) {
    throw new Error("DATABASE_URL is required for foreign-trade pack db")
  }

  const pool = new Pool({
    connectionString,
    max: 4,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  })
  pool.on("error", (err: Error) => {
    console.error("[pack:foreign-trade] PostgreSQL pool error:", err.message)
  })

  cached = new PrismaClient({ adapter: new PrismaPg(pool) })
  return cached
}
