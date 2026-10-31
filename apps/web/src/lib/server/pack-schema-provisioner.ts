/**
 * Pack Schema Provisioner（B3.1）
 *
 * 职责：安装行业包时，按包内 `schemas/migrations/*.sql` 在 PostgreSQL 中创建
 *       包专属 schema（如 `pack_foreign_trade`）与表。
 *
 * 依据 ADR-041：
 *   - 包表只属于 `pack_<id>` schema，禁止外键指向底座 public 表；
 *   - 迁移脚本随包发布，安装器按文件名顺序执行；
 *   - 幂等：脚本必须使用 `CREATE SCHEMA/TABLE/INDEX IF NOT EXISTS`。
 *
 * 开关：`ORRIX_PACK_SCHEMA_PROVISION=1` 时真正执行 DDL；
 *       未设置时仅做「脚本存在性 + 语法切分」的 dry-run（B3.1 默认）；
 *       B4 安装器硬化后默认开启。
 */
import fs from "fs"
import path from "path"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"

const PACK_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/
export const PACK_SCHEMA_PROVISION_ENV = "ORRIX_PACK_SCHEMA_PROVISION"

/** 建表失败（安装器捕获后回滚安装状态并写审计）。 */
export class PackSchemaProvisionError extends Error {
  readonly packId: string

  constructor(packId: string, message: string, options?: { cause?: unknown }) {
    super(`Pack schema provision failed for ${packId}: ${message}`)
    this.name = "PackSchemaProvisionError"
    this.packId = packId
    if (options?.cause !== undefined) this.cause = options.cause
  }
}

/** 最小 SQL 执行器接口（Prisma Client 或测试替身）。 */
export interface PackSchemaExecutor {
  $executeRawUnsafe(query: string): Promise<number>
}

export interface ProvisionPackSchemaParams {
  packId: string
  /** 是否真正执行 DDL；缺省读取环境开关。 */
  apply?: boolean
  /** 自定义 SQL 执行器（单测注入）。 */
  client?: PackSchemaExecutor
  /** 自定义迁移目录（单测注入）。 */
  migrationsDir?: string
}

export interface ProvisionPackSchemaResult {
  packId: string
  migrationsDir: string
  appliedFiles: string[]
  statements: number
  dryRun: boolean
}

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

/** 包迁移目录：industry-packs/<packId>/schemas/migrations */
export function resolvePackMigrationsDir(packId: string): string {
  return path.join(resolvePacksDir(), packId, "schemas", "migrations")
}

/**
 * 切分 SQL 脚本为单条语句。
 *
 * 仅用于受控的包迁移脚本（无存储过程 / 无 DO $$ 块）；
 * 去掉 `--` 行注释后按 `;` 切分。
 */
export function splitSqlStatements(sql: string): string[] {
  const withoutComments = sql
    .split(/\r?\n/)
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n")
  return withoutComments
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0)
}

/** 是否允许真正执行 DDL（B3.1 默认关闭，B4 起默认开启）。 */
export function isPackSchemaProvisionEnabled(): boolean {
  const raw = process.env[PACK_SCHEMA_PROVISION_ENV]
  if (raw === undefined || raw === "") return false
  return raw === "1" || raw.toLowerCase() === "true"
}

/**
 * 执行（或 dry-run）包建表脚本。
 *
 * @throws PackSchemaProvisionError packId 非法 / 迁移目录或脚本缺失 / DDL 执行失败
 */
export async function provisionPackSchema(
  params: ProvisionPackSchemaParams,
): Promise<ProvisionPackSchemaResult> {
  const { packId } = params
  if (!PACK_ID_PATTERN.test(packId)) {
    throw new PackSchemaProvisionError(packId, "packId 不符合命名规范")
  }

  const migrationsDir = params.migrationsDir ?? resolvePackMigrationsDir(packId)
  if (!fs.existsSync(migrationsDir)) {
    throw new PackSchemaProvisionError(
      packId,
      `迁移目录不存在：${migrationsDir}`,
    )
  }

  const files = fs
    .readdirSync(migrationsDir)
    .filter((file) => file.endsWith(".sql"))
    .sort()
  if (files.length === 0) {
    throw new PackSchemaProvisionError(packId, "迁移目录中没有 .sql 脚本")
  }

  const apply = params.apply ?? isPackSchemaProvisionEnabled()
  const client = (params.client ?? (prisma as unknown as PackSchemaExecutor)) as PackSchemaExecutor
  const appliedFiles: string[] = []
  let statements = 0

  for (const file of files) {
    const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8")
    const parts = splitSqlStatements(sql)
    if (parts.length === 0) continue

    if (!apply) {
      statements += parts.length
      appliedFiles.push(file)
      continue
    }

    for (const statement of parts) {
      try {
        await client.$executeRawUnsafe(statement)
      } catch (error) {
        throw new PackSchemaProvisionError(
          packId,
          `执行 ${file} 失败：${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        )
      }
      statements += 1
    }
    appliedFiles.push(file)
    logger.info("[pack-schema] 已应用建表脚本", {
      packId,
      file,
      statements: parts.length,
    })
  }

  return {
    packId,
    migrationsDir,
    appliedFiles,
    statements,
    dryRun: !apply,
  }
}
