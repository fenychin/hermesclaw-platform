/**
 * B3.1 e2e：裸底座 → 装 foreign-trade → 包独立 schema → pack-runtime 操作闭环（真实 PG）
 *
 * 运行：
 *   DATABASE_URL=postgresql://…/orrix_test ORRIX_PACK_SCHEMA_PROVISION=1 pnpm packs:e2e
 *
 * 覆盖：
 *   1. provisionPackSchema 创建 pack_foreign_trade schema + 3 表（真实 DDL）；
 *   2. 宿主 pack-db-factory 动态加载包生成 client 并连接；
 *   3. inquiry.create → inquiry.list 真实数据闭环 + 包表 workspaceId 落库；
 *   4. quotation.list / exchangeRate.list 读取包独立 schema；
 *   5. 清理：DROP SCHEMA、删除安装记录与测试 workspace。
 */
import { Client } from "pg"
import { provisionPackSchema } from "../src/lib/server/pack-schema-provisioner"
import { createPackDbClient, disconnectPackDb } from "../src/lib/server/pack-db-factory"
import { prisma } from "../src/lib/prisma"
import { operations } from "../../../industry-packs/foreign-trade/src/runtime"

const PACK_ID = "foreign-trade"
const PACK_VERSION = "1.3.0"
const WORKSPACE_ID = `ws-e2e-pack-${Date.now()}`
const INSTALLATION_ID = `ins-e2e-${Date.now()}`

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`E2E 断言失败：${message}`)
}

async function main() {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL 未设置（需指向隔离测试库，如 orrix_test）")
  }

  const admin = new Client({ connectionString: process.env.DATABASE_URL })
  await admin.connect()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 包生成 client 类型随包而异
  let packDb: any

  try {
    // 幂等清理（上次失败残留）
    await admin.query('DROP SCHEMA IF EXISTS "pack_foreign_trade" CASCADE')
    await admin.query('DELETE FROM "IndustryPackInstallation" WHERE "workspaceId" = $1', [WORKSPACE_ID])
    await admin.query('DELETE FROM "Workspace" WHERE "id" = $1', [WORKSPACE_ID])

    await admin.query('INSERT INTO "Workspace" ("id","name") VALUES ($1,$2)', [
      WORKSPACE_ID,
      "Pack Runtime E2E",
    ])
    await admin.query(
      `INSERT INTO "IndustryPackInstallation"
         ("id","installationId","workspaceId","packId","packName","packVersion","status","manifest","installedBy","createdAt","updatedAt")
       VALUES ($1,$2,$3,$4,$5,$6,'installed','{}'::jsonb,'e2e',NOW(),NOW())`,
      [INSTALLATION_ID, INSTALLATION_ID, WORKSPACE_ID, PACK_ID, "外贸行业包", PACK_VERSION],
    )
    console.log(`✓ 准备安装态：workspace=${WORKSPACE_ID} installation=${INSTALLATION_ID}`)

    // 1. 包强 schema 建表
    const provision = await provisionPackSchema({ packId: PACK_ID, apply: true })
    assert(!provision.dryRun, "provision 应为 apply=true")
    assert(provision.appliedFiles.length > 0, "应至少应用一个迁移文件")
    console.log(`✓ 建表完成：files=${provision.appliedFiles.join(",")} statements=${provision.statements}`)

    // 2. 宿主创建包独立 client
    packDb = await createPackDbClient(PACK_ID)
    const ctx = {
      packId: PACK_ID,
      packVersion: PACK_VERSION,
      workspaceId: WORKSPACE_ID,
      traceId: "e2e-trace",
      db: packDb,
      services: {
        llm: { complete: async () => "" },
        audit: { write: async () => undefined },
        connectors: { execute: async () => ({ result: null }) },
        memory: { read: async () => null, write: async () => undefined },
        artifacts: { put: async () => ({ artifactId: "artifact-e2e" }) },
      },
    }

    // 3. inquiry.create → inquiry.list
    const created = (await operations["inquiry.create"]!(
      {
        fromEmail: "buyer@acme.example",
        subject: "RFQ 1000pcs",
        content: "Please quote 1000 pcs stainless steel bottle",
        countryCode: "US",
      },
      ctx,
    )) as { id?: string }
    assert(created.id, "inquiry.create 应返回 id")
    console.log(`✓ inquiry.create -> ${created.id}`)

    const list = await operations["inquiry.list"]!({ page: 1, limit: 20 }, ctx)
    assert(JSON.stringify(list).includes("RFQ 1000pcs"), "inquiry.list 应包含新建询盘")
    console.log("✓ inquiry.list 返回新建询盘")

    const rows = await packDb.inquiry.findMany({ where: { workspaceId: WORKSPACE_ID } })
    assert(rows.length === 1, "包表应按 workspaceId 落库 1 条")
    assert(rows[0].workspaceId === WORKSPACE_ID, "workspaceId 列应强制一致")
    console.log("✓ 包表 workspaceId 落库校验通过")

    const quotations = await operations["quotation.list"]!({}, ctx)
    assert(Array.isArray(quotations) && quotations.length === 0, "quotation.list 应为空数组")
    const rates = await operations["exchangeRate.list"]!({}, ctx)
    assert(Array.isArray(rates), "exchangeRate.list 应返回数组")
    console.log("✓ quotation.list / exchangeRate.list 读取包 schema")

    console.log("\n✅ B3.1 pack-runtime e2e 全部通过")
  } finally {
    try {
      await admin.query('DROP SCHEMA IF EXISTS "pack_foreign_trade" CASCADE')
      await admin.query('DELETE FROM "IndustryPackInstallation" WHERE "workspaceId" = $1', [WORKSPACE_ID])
      await admin.query('DELETE FROM "Workspace" WHERE "id" = $1', [WORKSPACE_ID])
    } catch (error) {
      console.warn("清理失败（不阻断结果）:", error instanceof Error ? error.message : error)
    }
    await disconnectPackDb()
    await prisma.$disconnect().catch(() => undefined)
    await admin.end()
  }
}

main().catch((error) => {
  console.error("\n❌ B3.1 pack-runtime e2e 失败：")
  console.error(error instanceof Error ? error.stack ?? error.message : error)
  process.exit(1)
})
