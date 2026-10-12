/**
 * Prisma Seed 共享工具
 * —— 提供各种子脚本共用的 PrismaClient 工厂等通用逻辑。
 *    消除 seed-*.ts 中重复的 adapter + client 初始化代码。
 *
 * 用法：
 *   import { createSeedPrisma } from './seed-utils'
 *   const prisma = createSeedPrisma()
 *
 * P2-1 修复（2026-07-19）：切换到 prisma-v3 client
 *   原因：prisma-v2/client 已损坏（PrismaClient is not a constructor），
 *         项目运行时已全面使用 prisma-v3，seed 脚本应同步切换。
 */
import { PrismaClient } from '../apps/web/src/generated/prisma-v3/client'
import { PrismaPg } from '@prisma/adapter-pg'
import { Pool } from 'pg'

/**
 * 创建用于 seed 脚本的 PrismaClient 实例
 * —— 统一 PostgreSQL adapter 配置，解决与 schema postgres provider 冲突问题
 *
 * P0-003: 移除 localhost fallback。DATABASE_URL 缺失时 fail-fast，
 * 禁止生产环境回退到 localhost 数据库。
 */
export function createSeedPrisma(opts?: {
  /** 数据库连接串，默认取 DATABASE_URL 环境变量（缺失则抛错） */
  databaseUrl?: string
  /** Prisma 日志级别，默认只输出 error 与 warn */
  log?: Array<'query' | 'info' | 'warn' | 'error'>
}): PrismaClient {
  const connectionString = opts?.databaseUrl ?? process.env['DATABASE_URL']
  if (!connectionString || connectionString.trim() === '') {
    throw new Error(
      'DATABASE_URL is required for seed scripts. ' +
        'Set it in your environment or .env file. ' +
        'Production must never fall back to a localhost database.',
    )
  }
  const pool = new Pool({ connectionString, max: 2 })
  const adapter = new PrismaPg(pool)

  return new PrismaClient({
    adapter,
    log: opts?.log ?? ['error', 'warn'],
  })
}

