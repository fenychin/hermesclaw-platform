/**
 * E 阶段门禁验证：模拟 KB 活跃资产种子脚本
 *
 * 用途：向第一个 workspace 插入 5 条 active 状态的 KnowledgeAsset，
 * 验证 eval-gate.ts 的 KB 资产门槛检查分支。
 *
 * 运行：
 *   插入：pnpm exec tsx --tsconfig tsconfig.scripts.json scripts/verification/seed-mock-kb.ts
 *   清理：pnpm exec tsx --tsconfig tsconfig.scripts.json scripts/verification/seed-mock-kb.ts --cleanup
 *
 * 注意：这仅验证门禁脚本的 Prisma 计数逻辑。
 * 运行时慢道检索走内存 KnowledgeAssetStore（经 ingest 链路填充），
 * DB 行不会自动进入内存 store —— 慢道真实检索仍需走正式 ingest。
 */
import 'dotenv/config'
import { PrismaClient } from "../../apps/web/src/generated/prisma-v3/client.js"
import { PrismaPg } from "@prisma/adapter-pg"
import { Pool } from "pg"

const MOCK_TITLE_PREFIX = "[MOCK-GATE]"

const prisma = new PrismaClient({
  adapter: new PrismaPg(
    new Pool({
      connectionString:
        process.env.DATABASE_URL ?? "postgresql://localhost:5432/hermesclaw_dev",
      max: 5,
    }),
  ),
})

const MOCK_ASSETS = [
  { kind: "document", title: "Q4 营收目标文档", businessDomain: "finance" },
  { kind: "document", title: "东南亚市场竞品分析", businessDomain: "market" },
  { kind: "document", title: "客户满意度评分报告", businessDomain: "customer" },
  { kind: "document", title: "技术架构设计规范", businessDomain: "engineering" },
  { kind: "document", title: "产品发布流程手册", businessDomain: "product" },
]

async function cleanup() {
  const deleted = await prisma.knowledgeAsset.deleteMany({
    where: { title: { startsWith: MOCK_TITLE_PREFIX } },
  })
  console.log(`已清理 ${deleted.count} 条模拟资产`)
}

async function seed() {
  // 先清理旧模拟数据（幂等）
  await cleanup()

  const workspace = await prisma.workspace.findFirst({
    select: { id: true, name: true },
  })
  if (!workspace) {
    console.error("✗ 数据库中无 workspace，无法插入模拟资产")
    process.exit(1)
  }

  const stamp = Date.now()
  const rows = MOCK_ASSETS.map((a, i) => ({
    assetId: `mock-gate-asset-${stamp}-${i + 1}`,
    tenantId: workspace.id,
    kind: a.kind,
    title: `${MOCK_TITLE_PREFIX} ${a.title}`,
    businessDomain: a.businessDomain,
    sensitivity: "internal",
    retentionPolicyId: "rp-default",
    status: "active",
    owner: "seed-mock-kb",
    aclVersion: "acl-v1",
    auditTraceId: `mock-gate-trace-${stamp}`,
    metadata: { mock: true, seededAt: new Date().toISOString() },
  }))

  const inserted = await prisma.knowledgeAsset.createMany({ data: rows })
  console.log(
    `✓ 已向 workspace "${workspace.name}" (${workspace.id}) 插入 ${inserted.count} 条 active 模拟资产`,
  )
}

async function main() {
  if (process.argv.includes("--cleanup")) {
    await cleanup()
  } else {
    await seed()
  }
}

main()
  .catch((err) => {
    console.error("种子脚本异常:", err)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())