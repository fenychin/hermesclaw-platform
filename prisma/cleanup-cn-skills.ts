/**
 * cleanup-cn-skills.ts  [P2-1 修复配套脚本（2026-07-19）]
 *
 * 用途：清理数据库中 name 不符合 `^[a-z0-9-]+$` 的旧中文 Skill 记录
 *
 * 背景：
 *   seed-ft-skills.ts 已弃用，但历史写入的中文 name 技能仍残留在 DB 中。
 *   这些记录会破坏 /brain/skills 主页面的展示与 SDK 校验。
 *   本脚本幂等清理这些记录，由 seed-skills.ts 后续 upsert 写入正确的英文 name。
 *
 * 用法：pnpm --filter @hermesclaw/web exec tsx ../../prisma/cleanup-cn-skills.ts
 */
import 'dotenv/config'
// P2-1 修复：直接用 prisma-v3 client（prisma-v2 已弃用，且 createSeedPrisma 会失败）
import { PrismaClient } from '../apps/web/src/generated/prisma-v3/client'
import { PrismaPg } from '@prisma/adapter-pg'
import { Pool } from 'pg'

const connectionString = process.env['DATABASE_URL']
if (!connectionString || connectionString.trim() === '') {
  throw new Error('DATABASE_URL is required for seed scripts.')
}

const pool = new Pool({ connectionString, max: 2 })
const adapter = new PrismaPg(pool)
const prisma = new PrismaClient({ adapter, log: ['error', 'warn'] })

async function main() {
  console.log('🧹 清理中文 name 的 Skill 记录（P2-1 修复）...\n')

  const skills = await prisma.skill.findMany({ select: { id: true, name: true } })
  const cnSkills = skills.filter((s) => !/^[a-z0-9-]+$/.test(s.name))

  console.log(`   总 Skill 数: ${skills.length}`)
  console.log(`   中文 name 数: ${cnSkills.length}\n`)

  if (cnSkills.length === 0) {
    console.log('✅ 无需清理，数据库已干净')
    return
  }

  for (const s of cnSkills) {
    console.log(`   - ${s.id} | ${s.name}`)
  }

  // 先清理关联的 SkillBinding（外键约束）
  const bindingResult = await prisma.skillBinding.deleteMany({
    where: { skillId: { in: cnSkills.map((s) => s.id) } },
  })
  console.log(`\n   删除 SkillBinding: ${bindingResult.count} 条`)

  // 再清理 Skill 本身
  const skillResult = await prisma.skill.deleteMany({
    where: { id: { in: cnSkills.map((s) => s.id) } },
  })
  console.log(`   删除 Skill: ${skillResult.count} 条`)

  console.log('\n✅ 清理完成，请运行 seed:skills 重新写入英文 name 的 Skill')
  await prisma.$disconnect()
  await pool.end()
}

main().catch((err) => {
  console.error('❌ 清理失败:', err.message)
  console.error(err.stack)
  process.exit(1)
})
