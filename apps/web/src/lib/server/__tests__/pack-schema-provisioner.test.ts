/**
 * B3.1 单元测试：Pack Schema Provisioner（无需数据库）
 */
import { describe, it, expect } from "vitest"
import fs from "fs"
import os from "os"
import path from "path"
import {
  PackSchemaProvisionError,
  isPackSchemaProvisionEnabled,
  provisionPackSchema,
  resolvePackMigrationsDir,
  splitSqlStatements,
} from "../pack-schema-provisioner"

describe("splitSqlStatements", () => {
  it("按分号切分并去掉注释/空语句", () => {
    const sql = `
-- comment
CREATE SCHEMA IF NOT EXISTS "pack_demo";
CREATE TABLE IF NOT EXISTS "pack_demo"."items" (
  "id" TEXT NOT NULL
);
`
    const statements = splitSqlStatements(sql)
    expect(statements).toHaveLength(2)
    expect(statements[0]).toContain("CREATE SCHEMA")
    expect(statements[1]).toContain("CREATE TABLE")
  })
})

describe("isPackSchemaProvisionEnabled", () => {
  it("默认关闭（B3.1 opt-in），显式 1/true 时开启", () => {
    const original = process.env.ORRIX_PACK_SCHEMA_PROVISION
    try {
      delete process.env.ORRIX_PACK_SCHEMA_PROVISION
      expect(isPackSchemaProvisionEnabled()).toBe(false)
      process.env.ORRIX_PACK_SCHEMA_PROVISION = "1"
      expect(isPackSchemaProvisionEnabled()).toBe(true)
      process.env.ORRIX_PACK_SCHEMA_PROVISION = "true"
      expect(isPackSchemaProvisionEnabled()).toBe(true)
      process.env.ORRIX_PACK_SCHEMA_PROVISION = "0"
      expect(isPackSchemaProvisionEnabled()).toBe(false)
    } finally {
      if (original === undefined) delete process.env.ORRIX_PACK_SCHEMA_PROVISION
      else process.env.ORRIX_PACK_SCHEMA_PROVISION = original
    }
  })
})

describe("resolvePackMigrationsDir", () => {
  it("解析到 industry-packs/<id>/schemas/migrations", () => {
    const dir = resolvePackMigrationsDir("foreign-trade")
    expect(dir.replace(/\\/g, "/")).toMatch(/industry-packs\/foreign-trade\/schemas\/migrations$/)
  })
})

describe("provisionPackSchema", () => {
  it("非法 packId 抛 PackSchemaProvisionError", async () => {
    await expect(
      provisionPackSchema({ packId: "Invalid Pack!", apply: false }),
    ).rejects.toBeInstanceOf(PackSchemaProvisionError)
  })

  it("迁移目录/脚本缺失时抛错", async () => {
    await expect(
      provisionPackSchema({ packId: "nonexistent-pack", apply: false }),
    ).rejects.toBeInstanceOf(PackSchemaProvisionError)
  })

  it("dry-run：读取真实 foreign-trade DDL 并统计语句，不执行", async () => {
    const result = await provisionPackSchema({ packId: "foreign-trade", apply: false })
    expect(result.dryRun).toBe(true)
    expect(result.appliedFiles.length).toBeGreaterThan(0)
    expect(result.statements).toBeGreaterThan(5)
    expect(result.migrationsDir.replace(/\\/g, "/")).toContain(
      "industry-packs/foreign-trade/schemas/migrations",
    )
  })

  it("dry-run：读取真实 content-factory DDL（37 表）", async () => {
    const result = await provisionPackSchema({ packId: "content-factory", apply: false })
    expect(result.dryRun).toBe(true)
    expect(result.statements).toBeGreaterThan(100)
  })

  it("apply=true 时按脚本顺序调用执行器，且执行失败抛错", async () => {
    const executed: string[] = []
    const result = await provisionPackSchema({
      packId: "foreign-trade",
      apply: true,
      client: {
        async $executeRawUnsafe(query: string) {
          executed.push(query)
          return 1
        },
      },
    })
    expect(result.dryRun).toBe(false)
    expect(executed.length).toBe(result.statements)
    expect(executed[0]).toContain("CREATE SCHEMA")

    const failingDir = fs.mkdtempSync(path.join(os.tmpdir(), "orrix-pack-sql-"))
    fs.writeFileSync(path.join(failingDir, "001_bad.sql"), "CREATE TABLE bad (;", "utf8")
    await expect(
      provisionPackSchema({
        packId: "foreign-trade",
        apply: true,
        migrationsDir: failingDir,
        client: {
          async $executeRawUnsafe() {
            throw new Error("boom")
          },
        },
      }),
    ).rejects.toBeInstanceOf(PackSchemaProvisionError)
    fs.rmSync(failingDir, { recursive: true, force: true })
  })
})
