/**
 * 通用 Pack Runtime E2E（任意行业包/官方插件）
 *
 * 运行：
 *   ORRIX_PACK_SCHEMA_PROVISION=1 ORRIX_E2E_PACK=<packId> pnpm packs:e2e
 *
 * 覆盖（全部真实 PG）：
 *   1. 按包 manifest 声明 provision 包独立 schema/表；
 *   2. 经底座唯一入口 `invokePackOperation` 调用（含 pack host 注入/安装态校验/审计）；
 *   3. 执行包内声明的 GET operations；
 *   4. 如包提供 `e2e/fixtures.json`，执行写 operation 并断言读回内容；
 *   5. 清理 schema / 安装记录 / 测试 workspace。
 *
 * 约定：底座不内置任何具体行业数据；包专属断言放在
 * `industry-packs/<packId>/e2e/fixtures.json`。
 */
import fs from "fs"
import path from "path"
import { fileURLToPath } from "url"
import { Client } from "pg"
import YAML from "yaml"
import { provisionPackSchema } from "../src/lib/server/pack-schema-provisioner"
import { disconnectPackDb } from "../src/lib/server/pack-db-factory"
import { prisma } from "../src/lib/prisma"
import { invokePackOperation } from "../src/lib/server/pack-runtime-service"
import type { WorkspaceContext } from "../src/lib/workspace"

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(scriptDir, "..", "..", "..")

function argValue(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag)
  return idx >= 0 ? process.argv[idx + 1] : undefined
}

const packId = argValue("--pack") ?? process.env.ORRIX_E2E_PACK
if (!packId) {
  console.error("缺少目标包：请使用 --pack <packId> 或 ORRIX_E2E_PACK=<packId>")
  process.exit(1)
}
if (!/^[a-z0-9][a-z0-9-]*$/.test(packId)) {
  console.error(`非法 packId：${packId}`)
  process.exit(1)
}

const packDir = path.join(repoRoot, "industry-packs", packId)
if (!fs.existsSync(packDir)) {
  console.error(`包不存在：industry-packs/${packId}`)
  process.exit(1)
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`E2E 断言失败：${message}`)
}

interface PackFixture {
  writes?: Array<{ operation: string; input: Record<string, unknown>; expectContains?: string }>
  reads?: Array<{ operation?: string; assertArray?: boolean }>
}

async function main() {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL 未设置（需指向隔离测试库，如 orrix_test）")
  }
  process.env.ORRIX_PACK_SCHEMA_PROVISION = process.env.ORRIX_PACK_SCHEMA_PROVISION ?? "1"

  const manifest = YAML.parse(fs.readFileSync(path.join(packDir, "manifest.yaml"), "utf8")) as {
    name?: string
    version?: string
    operations?: Array<{ operation?: string; method?: string }>
  }
  const packName = String(manifest.name ?? packId)
  const packVersion = String(manifest.version ?? "0.0.0")
  const declaredOps = Array.isArray(manifest.operations) ? manifest.operations : []

  const fixturesPath = path.join(packDir, "e2e", "fixtures.json")
  const fixtures: PackFixture = fs.existsSync(fixturesPath)
    ? (JSON.parse(fs.readFileSync(fixturesPath, "utf8")) as PackFixture)
    : {}

  const workspaceId = `ws-e2e-pack-${packId}-${Date.now()}`
  const installationId = `ins-e2e-${packId}-${Date.now()}`
  const ctx = { workspaceId, userId: "e2e", role: "OWNER" } as unknown as WorkspaceContext

  // schema 名从包 DDL 读取（回退 pack_<id>）
  const migrationsDir = path.join(packDir, "schemas", "migrations")
  let schemaName = `pack_${packId.replace(/-/g, "_")}`
  if (fs.existsSync(migrationsDir)) {
    for (const file of fs.readdirSync(migrationsDir).filter((f) => f.endsWith(".sql"))) {
      const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8")
      const match = sql.match(/CREATE\s+SCHEMA(?:\s+IF\s+NOT\s+EXISTS)?\s+"([^"]+)"/i)
      if (match) {
        schemaName = match[1]
        break
      }
    }
  }
  console.log(`→ pack=${packId}@${packVersion} schema=${schemaName} operations=${declaredOps.length}`)

  const admin = new Client({ connectionString: process.env.DATABASE_URL })
  await admin.connect()

  try {
    await admin.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
    await admin.query('DELETE FROM "IndustryPackInstallation" WHERE "workspaceId" = $1', [workspaceId])
    await admin.query('DELETE FROM "AuditLog" WHERE "workspaceId" = $1', [workspaceId])
    await admin.query('DELETE FROM "Workspace" WHERE "id" = $1', [workspaceId])
    await admin.query('INSERT INTO "Workspace" ("id","name") VALUES ($1,$2)', [workspaceId, `Pack E2E ${packId}`])
    await admin.query(
      `INSERT INTO "IndustryPackInstallation"
         ("id","installationId","workspaceId","packId","packName","packVersion","status","manifest","installedBy","createdAt","updatedAt")
       VALUES ($1,$2,$3,$4,$5,$6,'installed','{}'::jsonb,'e2e',NOW(),NOW())`,
      [installationId, installationId, workspaceId, packId, packName, packVersion],
    )
    console.log(`✓ 准备安装态：workspace=${workspaceId}`)

    const provision = await provisionPackSchema({ packId, apply: true })
    assert(provision.appliedFiles.length > 0, "应至少应用一个迁移文件")
    console.log(`✓ 建表完成：files=${provision.appliedFiles.join(",")} statements=${provision.statements}`)

    if (declaredOps.length === 0) {
      console.log("✓ 包未声明 operations（资产型包），仅验证 schema/安装链路")
    }

    // 写 operation（可选 fixtures；经底座唯一入口，host 自动注入）
    for (const write of fixtures.writes ?? []) {
      const declaration = declaredOps.find((o) => o.operation === write.operation)
      assert(declaration, `operation ${write.operation} 未在 manifest 声明`)
      await invokePackOperation({
        packId,
        operation: write.operation,
        method: (declaration.method as "GET" | "POST") ?? "POST",
        input: write.input,
        ctx,
        actor: "e2e",
      })
      console.log(`✓ ${write.operation} 执行成功`)
      if (write.expectContains) {
        const listOp = declaredOps.find((o) => o.method === "GET" && o.operation)?.operation
        if (listOp) {
          const readBack = await invokePackOperation({
            packId,
            operation: listOp,
            method: "GET",
            input: {},
            ctx,
            actor: "e2e",
          })
          assert(
            JSON.stringify(readBack).includes(write.expectContains),
            `${listOp} 应包含写入内容 ${write.expectContains}`,
          )
          console.log(`✓ ${listOp} 读回写入内容`)
        }
      }
    }

    // GET operations（默认全部执行一次；fixtures.reads 可指定断言数组）
    const getOps = declaredOps
      .filter((o) => (o.method ?? "GET") === "GET" && o.operation)
      .map((o) => String(o.operation))
    for (const op of getOps) {
      const result = await invokePackOperation({
        packId,
        operation: op,
        method: "GET",
        input: {},
        ctx,
        actor: "e2e",
      })
      const spec = fixtures.reads?.find((r) => r.operation === op)
      if (spec?.assertArray) assert(Array.isArray(result), `${op} 应返回数组`)
      console.log(`✓ ${op} 调用成功`)
    }

    console.log(`\n✅ pack-runtime e2e 通过：${packId}`)
  } finally {
    try {
      await admin.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
      await admin.query('DELETE FROM "IndustryPackInstallation" WHERE "workspaceId" = $1', [workspaceId])
      await admin.query('DELETE FROM "AuditLog" WHERE "workspaceId" = $1', [workspaceId])
      await admin.query('DELETE FROM "Workspace" WHERE "id" = $1', [workspaceId])
    } catch (error) {
      console.warn("清理失败（不阻断结果）:", error instanceof Error ? error.message : error)
    }
    await disconnectPackDb()
    await prisma.$disconnect().catch(() => undefined)
    await admin.end()
  }
}

main().catch((error) => {
  console.error(`\n❌ pack-runtime e2e 失败（${packId}）：`)
  console.error(error instanceof Error ? error.stack ?? error.message : error)
  process.exit(1)
})
