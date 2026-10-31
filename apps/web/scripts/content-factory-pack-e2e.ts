/**
 * B3.2b-2 e2e：content-factory 写链路（真实 PG）
 *
 *   pnpm packs:build && pnpm packs:e2e:content
 *
 * 覆盖：
 *   1. 建 pack_content_factory schema + demo seed（BrandKit/Product/Campaign）；
 *   2. dist/runtime.mjs（预编译产物）加载 + 宿主 host 注入；
 *   3. 只读：campaign.list；
 *   4. 写入：campaign.create（服务层 BrandKit/Product 校验 + 审计）→ campaign.list 二次校验；
 *   5. 状态机：campaign.transition DRAFT → PLANNED；
 *   6. 清理：DROP SCHEMA + AuditLog/安装记录/workspace。
 */
import { readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { Client } from "pg"
import { provisionPackSchema } from "../src/lib/server/pack-schema-provisioner"
import { createPackDbClient, disconnectPackDb } from "../src/lib/server/pack-db-factory"
import { loadPackSrcModule } from "../src/lib/server/pack-module-loader"
import { prisma } from "../src/lib/prisma"
import { writeAuditLog } from "../src/lib/server/audit"
import { logger } from "../src/lib/logger"
import { setPackHost } from "../../../industry-packs/content-factory/src/server/host"

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, "..", "..", "..")
const PACK_ID = "content-factory"
const PACK_VERSION = "1.0.0"
const WORKSPACE_ID = `ws-e2e-cf-${Date.now()}`
const INSTALLATION_ID = `ins-e2e-cf-${Date.now()}`
const PACK_CATALOG_ID = `pack-catalog-${PACK_ID}`

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`E2E 断言失败：${message}`)
}

function splitSql(sql: string): string[] {
  return sql
    .split(/\r?\n/)
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean)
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
    // 幂等清理
    await admin.query('DROP SCHEMA IF EXISTS "pack_content_factory" CASCADE')
    await admin.query('DELETE FROM "AuditLog" WHERE "workspaceId" = $1', [WORKSPACE_ID])
    await admin.query('DELETE FROM "IndustryPackInstallation" WHERE "workspaceId" = $1', [WORKSPACE_ID])
    await admin.query('DELETE FROM "Workspace" WHERE "id" = $1', [WORKSPACE_ID])

    await admin.query('INSERT INTO "Workspace" ("id","name") VALUES ($1,$2)', [
      WORKSPACE_ID,
      "Content Factory Pack E2E",
    ])
    await admin.query(
      `INSERT INTO "IndustryPackInstallation"
         ("id","installationId","workspaceId","packId","packName","packVersion","status","manifest","installedBy","createdAt","updatedAt")
       VALUES ($1,$2,$3,$4,$5,$6,'installed','{}'::jsonb,'e2e',NOW(),NOW())`,
      [INSTALLATION_ID, INSTALLATION_ID, WORKSPACE_ID, PACK_ID, "内容工厂与营销获客包", PACK_VERSION],
    )
    // IndustryPack 为底座平台级内容模板目录（campaign.create 校验归属；表名 @@map industry_packs）
    await admin.query(
      `INSERT INTO "industry_packs" ("id","code","name","targetIndustry","status","version","createdAt","updatedAt")
       VALUES ($1,$2,$3,$4,'active','1.0.0',NOW(),NOW())
       ON CONFLICT ("code") DO UPDATE SET "status" = 'active'`,
      [`pack-catalog-${PACK_ID}`, PACK_ID, "内容工厂与营销获客包", "marketing"],
    )
    console.log(`✓ 准备安装态：workspace=${WORKSPACE_ID}`)

    // 1. 建表
    const provision = await provisionPackSchema({ packId: PACK_ID, apply: true })
    assert(!provision.dryRun, "provision 应 apply=true")
    console.log(`✓ 建表完成：statements=${provision.statements}`)

    // 2. demo seed
    const seedSql = readFileSync(
      join(repoRoot, "industry-packs", PACK_ID, "schemas", "seeds", "001_demo.sql"),
      "utf8",
    ).replaceAll("{{workspaceId}}", WORKSPACE_ID)
    for (const statement of splitSql(seedSql)) await admin.query(statement)
    console.log("✓ demo seed 导入（BrandKit/Product/Campaign）")

    // 3. 加载 dist/runtime.mjs（优先预编译产物）
    const mod = (await loadPackSrcModule(PACK_ID, "runtime")) as {
      operations: Record<string, (input: unknown, ctx: unknown) => Promise<unknown>>
    }
    assert(mod.operations, "runtime.mjs 应导出 operations")
    console.log(`✓ 加载预编译 runtime：operations=${Object.keys(mod.operations).join(",")}`)

    // 4. 宿主注入
    packDb = await createPackDbClient(PACK_ID)
    setPackHost({
      db: packDb,
      baseDb: prisma,
      audit: (input) => writeAuditLog(input as Parameters<typeof writeAuditLog>[0]),
      storeReceipt: async () => ({}),
      verifyReceiptHash: () => ({ valid: true }),
      quoteStudioBilling: () => ({}),
      logger,
    } as never)

    const ctx = {
      packId: PACK_ID,
      packVersion: PACK_VERSION,
      workspaceId: WORKSPACE_ID,
      traceId: "e2e-cf-trace",
      actor: "e2e",
      db: packDb,
      services: {},
    }

    // 5. 只读：seed 的 campaign
    const seeded = (await mod.operations["campaign.list"]!({}, ctx)) as Array<{
      id: string
      status: string
    }>
    assert(seeded.length === 1, "campaign.list 应返回 1 条 seed campaign")
    assert(seeded[0]?.id === "cf-seed-campaign-001", "seed campaign id 不符")
    console.log("✓ campaign.list 读取 seed 数据")

    // 6. 写入：创建 campaign
    const created = (await mod.operations["campaign.create"]!(
      {
        brandKitId: "cf-seed-brand-001",
        industryPackId: PACK_CATALOG_ID,
        name: "E2E 内容战役",
        businessGoal: "awareness",
        productIds: ["cf-seed-product-001"],
        channels: ["tiktok"],
      },
      ctx,
    )) as { id?: string; status?: string }
    assert(created.id, "campaign.create 应返回 id")
    assert(created.status === "DRAFT", "新建 campaign 状态应为 DRAFT")
    console.log(`✓ campaign.create -> ${created.id}`)

    const afterCreate = (await mod.operations["campaign.list"]!({}, ctx)) as Array<{ id: string }>
    assert(afterCreate.length === 2, "campaign.list 应返回 2 条")

    // 7. 状态机：DRAFT → PLANNED
    const transitioned = (await mod.operations["campaign.transition"]!(
      { id: created.id, toStatus: "PLANNED" },
      ctx,
    )) as { status?: string }
    assert(transitioned.status === "PLANNED", "campaign.transition 应转为 PLANNED")
    console.log("✓ campaign.transition DRAFT → PLANNED")

    // 8. 包表 + 审计校验
    const row = await packDb.campaign.findFirst({ where: { id: created.id } })
    assert(row?.status === "PLANNED", "包表状态应落库为 PLANNED")
    const auditCount = await prisma.auditLog.count({ where: { workspaceId: WORKSPACE_ID } })
    assert(auditCount > 0, "campaign 写入应产生审计日志")
    console.log(`✓ 包表落库 + 审计 ${auditCount} 条`)

    console.log("\n✅ B3.2b-2 content-factory 写链路 e2e 全部通过")
  } finally {
    try {
      await admin.query('DROP SCHEMA IF EXISTS "pack_content_factory" CASCADE')
      await admin.query('DELETE FROM "AuditLog" WHERE "workspaceId" = $1', [WORKSPACE_ID])
      await admin.query('DELETE FROM "IndustryPackInstallation" WHERE "workspaceId" = $1', [WORKSPACE_ID])
      await admin.query('DELETE FROM "Workspace" WHERE "id" = $1', [WORKSPACE_ID])
      await admin.query('DELETE FROM "industry_packs" WHERE "code" = $1', [PACK_ID])
    } catch (error) {
      console.warn("清理失败（不阻断结果）:", error instanceof Error ? error.message : error)
    }
    await disconnectPackDb()
    await prisma.$disconnect().catch(() => undefined)
    await admin.end()
  }
}

main().catch((error) => {
  console.error("\n❌ B3.2b-2 content-factory e2e 失败：")
  console.error(error instanceof Error ? error.stack ?? error.message : error)
  process.exit(1)
})
