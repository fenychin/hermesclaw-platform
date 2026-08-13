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
  const existingDefaultPolicy = await prisma.budgetPolicy.findFirst({
    where: { workspaceId: 'default', isDefault: true },
  })
  if (existingDefaultPolicy) {
    console.log('→ 默认预算策略已存在，跳过')
    await prisma.$disconnect()
    return
  }

  const policy = await prisma.budgetPolicy.create({
    data: {
      workspaceId: 'default',
      dailyTaskQuota: 100,
      dailyRealLlmCallQuota: 50,
      connectorCallQuota: 200,
      llmNodeWhitelist: JSON.stringify(['llm_summarize', 'llm_classify', 'llm_generate']),
      isDefault: true,
      createdBy: 'seed',
    },
  })
  console.log(`→ 已创建默认预算策略: policyId=${policy.policyId}`)
  console.log('  dailyTaskQuota=100, dailyRealLlmCallQuota=50, connectorCallQuota=200')
  await prisma.$disconnect()
}

seed().catch((err: any) => {
  console.error('❌ seed-budget-policy 失败:', err)
  process.exit(1)
})
