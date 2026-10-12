// P0 终态断言脚本（2026-09-07，复盘治理产出）
// 用途：seed 重放后验证 22 智能体终态可复现（demo 7 + foreign-trade 10 + industry-intelligence-v2 5）
// 运行：$env:DATABASE_URL='<目标库连接串>'; pnpm --filter @hermesclaw/web exec tsx ../../scripts/verification/verify-terminal-state.ts
import 'dotenv/config'
import { createSeedPrisma } from '../../prisma/seed-utils'

const prisma = createSeedPrisma()

async function main() {
  const total = await prisma.agent.count()
  const demo = await prisma.agent.count({ where: { source: 'demo' } })
  const pack = await prisma.agent.count({ where: { source: 'pack' } })
  const others = await prisma.agent.count({ where: { NOT: [{ source: 'demo' }, { source: 'pack' }] } })
  const retired = await prisma.agent.findMany({
    where: { id: { in: ['agent-001', 'agent-002', 'agent-008'] }, source: 'demo' },
    select: { id: true },
  })
  const packs = await prisma.industryPackInstallation.findMany({
    select: { packId: true, packVersion: true, status: true },
  })
  const demoList = await prisma.agent.findMany({ where: { source: 'demo' }, select: { id: true, name: true }, orderBy: { id: 'asc' } })
  const packList = await prisma.agent.findMany({ where: { source: 'pack' }, select: { id: true, name: true }, orderBy: { id: 'asc' } })

  console.log(`agents total=${total} (demo=${demo}, pack=${pack}, other=${others})`)
  console.log(`demo: ${demoList.map((a) => `${a.id}(${a.name})`).join(', ')}`)
  console.log(`pack: ${packList.map((a) => `${a.id}(${a.name})`).join(', ')}`)
  console.log(`installations: ${packs.map((p) => `${p.packId}@${p.packVersion}[${p.status}]`).join(', ') || '(none)'}`)
  console.log(`retired mocks leaked: ${retired.length ? retired.map((r) => r.id).join(',') : 'none'}`)

  const ok =
    total === 22 &&
    demo === 7 &&
    pack === 15 &&
    retired.length === 0 &&
    packs.some((p) => p.packId === 'foreign-trade') &&
    packs.some((p) => p.packId === 'industry-intelligence-v2')
  console.log(ok ? '✅ 终态断言通过：22 = demo 7 + foreign-trade 10 + industry-intelligence-v2 5' : '❌ 终态断言失败')
  if (!ok) process.exit(1)
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (e) => {
    console.error('verify failed:', e)
    await prisma.$disconnect()
    process.exit(1)
  })
