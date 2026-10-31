import { describe, it, expect } from "vitest"
import { readFileSync, existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, resolve, join } from "node:path"

/**
 * B4 起迁移历史收敛为单一基线 `0001_orrix_os_init`；
 * 本测试改为验证能力注册 5 张表已包含在基线中（原增量 migration 检查已随 B4 下线）。
 */
const __dirname = dirname(fileURLToPath(import.meta.url))
const MIGRATIONS_DIR = resolve(__dirname, "../../../../../../prisma/migrations")
const BASELINE_SQL = join(MIGRATIONS_DIR, "0001_orrix_os_init/migration.sql")
const ROLLBACK_PATH = resolve(__dirname, "../../../../../../prisma/rollback-n0-capability-registry.sql")

const NEW_TABLES = [
  "orrix_capability_contracts",
  "orrix_capability_implementations",
  "orrix_capability_policy_bindings",
  "orrix_capability_runtime_status",
  "orrix_capability_audit_events",
]

describe("迁移基线包含 capability registry 新表", () => {
  const sql = readFileSync(BASELINE_SQL, "utf-8")

  it("基线迁移文件存在", () => {
    expect(existsSync(BASELINE_SQL)).toBe(true)
  })

  it("包含 5 张 orrix_capability_* 表且均为 CREATE TABLE", () => {
    for (const t of NEW_TABLES) {
      expect(sql).toContain(`CREATE TABLE "${t}"`)
    }
  })

  it("基线中不存在 DROP TABLE/DROP COLUMN", () => {
    expect(sql).not.toMatch(/DROP TABLE/i)
    expect(sql).not.toMatch(/DROP COLUMN/i)
  })

  it("5 张新表均含 workspaceId 列（基线文本）", () => {
    for (const t of NEW_TABLES) {
      const start = sql.indexOf(`CREATE TABLE "${t}"`)
      expect(start).toBeGreaterThan(-1)
      const block = sql.slice(start)
      const nextCreate = block.indexOf("CREATE TABLE", 1)
      const tableBlock = nextCreate === -1 ? block : block.slice(0, nextCreate)
      expect(tableBlock).toMatch(/"workspaceId"/)
    }
  })
})

describe("回滚脚本（历史资产，保留供运维参考）", () => {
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
