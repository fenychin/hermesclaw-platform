/**
 * seed-budget-policy.ts
 * 创建默认 BudgetPolicy（Stage 1 P0）
 *
 * 三域归属：Hermes / Governance / Stage 1 P0
 *
 * 用法：pnpm --filter @hermesclaw/web exec tsx ../../prisma/seed-budget-policy.ts
 *
 * 注意：直接使用 @/generated/prisma-v3/client + PrismaPg adapter，
 * 绕过 seed-utils.ts 的 PrismaClient 导入问题（Prisma 7.x 导出类而非构造函数）。
 *
 * P1 止血修复：遍历所有 Workspace 记录，为每个尚未拥有默认策略的 workspace
 * 创建一条 isDefault=true 的 BudgetPolicy。原 P0 实现仅硬编码 workspaceId='default'，
 * 导致真实 workspace（非 'default'）无策略，invite-campaigns 创建链路被阻断。
 */
import 'dotenv/config'
import { PrismaClient } from '../apps/web/src/generated/prisma-v3/client'
import { PrismaPg } from '@prisma/adapter-pg'
import { Pool } from 'pg'

const connectionString = process.env['DATABASE_URL']
if (!connectionString || connectionString.trim() === '') {
  console.error('❌ DATABASE_URL 未设置')
  process.exit(1)
}

const pool = new Pool({ connectionString, max: 2 })
const adapter = new PrismaPg(pool)
const prisma: any = new (PrismaClient as any)({ adapter })

async function seed() {
  // 查询所有 workspace（不区分 kind，test 环境的 tester workspace 也会被覆盖）
  const workspaces = await prisma.workspace.findMany({
    select: { workspaceId: true, name: true, kind: true },
  })

  if (workspaces.length === 0) {
    console.log('→ 未找到任何 Workspace 记录，跳过')
    await prisma.$disconnect()
    return
  }

  let createdCount = 0
  let skippedCount = 0

  for (const ws of workspaces) {
    // 幂等：仅当该 workspace 尚无 isDefault=true 策略时创建
    const existing = await prisma.budgetPolicy.findFirst({
      where: { workspaceId: ws.workspaceId, isDefault: true },
      select: { policyId: true },
    })
    if (existing) {
      skippedCount++
      continue
    }

    const policy = await prisma.budgetPolicy.create({
      data: {
        workspaceId: ws.workspaceId,
        dailyTaskQuota: 100,
        dailyRealLlmCallQuota: 50,
        connectorCallQuota: 200,
        llmNodeWhitelist: JSON.stringify(['llm_summarize', 'llm_classify', 'llm_generate']),
        isDefault: true,
        createdBy: 'seed',
      },
    })
    createdCount++
    console.log(`→ 已为 workspace ${ws.name} (${ws.workspaceId}, kind=${ws.kind}) 创建默认策略: ${policy.policyId}`)
  }

  console.log(`\n✅ 完成：新建 ${createdCount} 条，跳过 ${skippedCount} 条（已存在默认策略）`)
  console.log('  配额：dailyTaskQuota=100, dailyRealLlmCallQuota=50, connectorCallQuota=200')
  await prisma.$disconnect()
}

seed().catch((err: any) => {
  console.error('❌ seed-budget-policy 失败:', err)
  process.exit(1)
})
