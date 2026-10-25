import { describe, it, expect } from "vitest"
import { readFileSync, readdirSync, existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, resolve, join } from "node:path"

const __dirname = dirname(fileURLToPath(import.meta.url))
const MIGRATIONS_DIR = resolve(__dirname, "../../../../../../prisma/migrations")
const ROLLBACK_PATH = resolve(__dirname, "../../../../../../prisma/rollback-n0-capability-registry.sql")

const NEW_TABLES = [
  "orrix_capability_contracts",
  "orrix_capability_implementations",
  "orrix_capability_policy_bindings",
  "orrix_capability_runtime_status",
  "orrix_capability_audit_events",
]

function findMigrationDir(): string {
  const dirs = readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name.includes("n0_capability_registry"))
    .map((d) => d.name)
    .sort()
  return dirs[dirs.length - 1] ?? ""
}

describe("migration SQL 纯增量检查", () => {
  const dir = findMigrationDir()
  const sql = dir ? readFileSync(join(MIGRATIONS_DIR, dir, "migration.sql"), "utf-8") : ""

  it("找到 n0_capability_registry migration 目录", () => {
    expect(dir).not.toBe("")
  })

  it("只含 5 个 CREATE TABLE", () => {
    expect(sql.match(/CREATE TABLE/g) ?? []).toHaveLength(5)
  })

  it("CREATE TABLE 均为 orrix_capability_* 新表", () => {
    const created = [...sql.matchAll(/CREATE TABLE "([^"]+)"/g)].map((m) => m[1])
    expect(created.sort()).toEqual([...NEW_TABLES].sort())
  })

  it("不含对任何表的 DROP", () => {
    expect(sql).not.toMatch(/DROP TABLE/i)
    expect(sql).not.toMatch(/DROP COLUMN/i)
  })

  it("不含对任何既有表的 ALTER", () => {
    expect(sql).not.toMatch(/ALTER TABLE/i)
  })

  it("5 张新表均含 workspaceId 列（migration 文本）", () => {
    for (const t of NEW_TABLES) {
      // 每张表的 CREATE 语句内应有 workspaceId 列
      const block = sql.slice(sql.indexOf(`CREATE TABLE "${t}"`))
      const nextCreate = block.indexOf("CREATE TABLE", 1)
      const tableBlock = nextCreate === -1 ? block : block.slice(0, nextCreate)
      expect(tableBlock).toMatch(/"workspaceId"/)
    }
  })
})

describe("回滚脚本", () => {
  it("回滚脚本文件存在", () => {
    expect(existsSync(ROLLBACK_PATH)).toBe(true)
  })

  it("回滚脚本含 5 个 DROP TABLE（可解析）", () => {
    const rollback = readFileSync(ROLLBACK_PATH, "utf-8")
    expect(rollback.match(/DROP TABLE IF EXISTS/g) ?? []).toHaveLength(5)
    for (const t of NEW_TABLES) {
      expect(rollback).toContain(`"${t}"`)
    }
  })

  it("回滚脚本附 prisma migrate resolve 说明", () => {
    const rollback = readFileSync(ROLLBACK_PATH, "utf-8")
    expect(rollback).toContain("migrate resolve")
  })
})
