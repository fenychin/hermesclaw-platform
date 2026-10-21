/**
 * Pack DB Factory（B3.1 / ADR-041）
 *
 * 职责：宿主侧创建「包独立 Prisma Client」并注入 `PackRuntimeContext.db`。
 *
 * 为什么在宿主：包目录（industry-packs/<id>/src）不携带 node_modules，
 * 无法解析 `@prisma/adapter-pg` / `pg`；因此由宿主（apps/web）持有驱动依赖，
 * 动态加载包生成产物 `industry-packs/<id>/generated/prisma/client` 后构造 client。
 *
 * Phase 1 限制：生成产物是 Prisma `prisma-client` generator 输出的 TS；
 * 生产环境需在 B3.1 后续/ B5 通过 `packs:build` 预编译为 `.mjs`（R-B3-1）。
 */
import fs from "fs"
import path from "path"
import { pathToFileURL } from "url"
import { PrismaPg } from "@prisma/adapter-pg"
import { Pool } from "pg"
import { logger } from "@/lib/logger"

const PACK_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/

interface CachedPackDb {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 包生成 client 类型随包而异，宿主不展开
  client: any
  pool: Pool
}

const packDbCache = new Map<string, CachedPackDb>()

function resolvePacksDir(): string {
  const candidates = [
    path.join(process.cwd(), "industry-packs"),
    path.resolve(process.cwd(), "..", "industry-packs"),
    path.resolve(process.cwd(), "..", "..", "industry-packs"),
  ]
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate
  }
  return candidates[candidates.length - 1]
}

/** 解析包生成 client 的入口文件（.ts / .mjs / .js）。 */
export function resolvePackGeneratedClient(packId: string): string | null {
  const base = path.join(resolvePacksDir(), packId, "generated", "prisma", "client")
  for (const ext of [".mjs", ".js", ".ts"]) {
    const candidate = base + ext
    if (fs.existsSync(candidate)) return candidate
  }
  return null
}

/** 断开并清理缓存的包 client（进程停机 / 测试清理用）。 */
export async function disconnectPackDb(packId?: string): Promise<void> {
  const targets = packId
    ? ([packId, packDbCache.get(packId)] as const)
    : (Array.from(packDbCache.entries())[0] ?? [undefined, undefined])
  void targets
  const ids = packId ? [packId] : Array.from(packDbCache.keys())
  for (const id of ids) {
    const cached = packDbCache.get(id)
    if (!cached) continue
    try {
      await cached.client.$disconnect()
    } catch {
      // ignore
    }
    try {
      await cached.pool.end()
    } catch {
      // ignore
    }
    packDbCache.delete(id)
    logger.info("[pack-db] 已断开包数据库连接", { packId: id })
  }
}

/**
 * 创建（或复用）包独立 Prisma Client。
 *
 * @throws Error packId 非法 / 生成产物缺失 / DATABASE_URL 未配置
 */
export async function createPackDbClient(packId: string): Promise<unknown> {
  if (!PACK_ID_PATTERN.test(packId)) {
    throw new Error(`packId 非法：${packId}`)
  }
  const cached = packDbCache.get(packId)
  if (cached) return cached.client

  const clientPath = resolvePackGeneratedClient(packId)
  if (!clientPath) {
    throw new Error(
      `包 ${packId} 缺少生成 client，请先执行 pnpm packs:generate`,
    )
  }

  const connectionString = process.env["DATABASE_URL"]
  if (!connectionString) {
    throw new Error("DATABASE_URL is required for pack db client")
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 动态加载生成模块，成员类型编译期不可知
  const mod = (await import(/* @vite-ignore */ pathToFileURL(clientPath).href)) as any
  const PrismaClient = mod.PrismaClient ?? mod.default?.PrismaClient
  if (typeof PrismaClient !== "function") {
    throw new Error(`包 ${packId} 生成 client 未导出 PrismaClient`)
  }

  const pool = new Pool({
    connectionString,
    max: 4,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  })
  pool.on("error", (error: Error) => {
    logger.error("[pack-db] PostgreSQL pool error", {
      packId,
      error: error.message,
    })
  })

  const client = new PrismaClient({ adapter: new PrismaPg(pool) })
  packDbCache.set(packId, { client, pool })
  logger.info("[pack-db] 已创建包数据库连接", { packId, clientPath })
  return client
}
