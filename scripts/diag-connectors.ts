/**
 * 连接器板块诊断脚本 - 查询 DB 真实状态
 */
import 'dotenv/config'
import { createSeedPrisma } from '../prisma/seed-utils'

const prisma = createSeedPrisma()

async function main() {
  console.log('\n=== 1. 全部连接器 (按 workspace 分组) ===')
  const all = await prisma.connector.findMany({
    orderBy: [{ workspaceId: 'asc' }, { category: 'asc' }, { name: 'asc' }],
    select: {
      id: true,
      name: true,
      category: true,
      source: true,
      workspaceId: true,
      status: true,
      requiredAutomationLevel: true,
      packId: true,
      config: true,
      createdAt: true,
    },
  })
  console.log(`总数: ${all.length}`)
  const byWs: Record<string, typeof all> = {}
  for (const c of all) {
    if (!byWs[c.workspaceId]) byWs[c.workspaceId] = []
    byWs[c.workspaceId].push(c)
  }
  for (const ws of Object.keys(byWs)) {
    console.log(`\n[workspaceId=${ws}] (${byWs[ws].length} 条):`)
    for (const c of byWs[ws]) {
      const cfg = (c.config || {}) as Record<string, any>
      console.log(`  - id=${c.id}`)
      console.log(`      name=${c.name} | category=${c.category} | source=${c.source}`)
      console.log(`      status=${c.status} | auto=${c.requiredAutomationLevel} | packId=${c.packId ?? '(无)'}`)
      console.log(`      config.registryType=${cfg.registryType ?? '(无)'} | config.authType=${cfg.authType ?? '(无)'}`)
      console.log(`      config.applyUrl=${cfg.applyUrl ?? '(无)'} | config.credentialKind=${cfg.credentialKind ?? '(无)'}`)
      console.log(`      createdAt=${c.createdAt.toISOString()}`)
    }
  }

  console.log('\n=== 2. REAL_CONNECTORS 应有的 13 条 ID ===')
  const { REAL_CONNECTORS } = await import('../apps/web/src/lib/server/connectors/real-connectors')
  console.log(`REAL_CONNECTORS 总数: ${REAL_CONNECTORS.length}`)
  for (const c of REAL_CONNECTORS) {
    const inDb = all.find((d) => d.id === c.id)
    console.log(`  - ${c.id} | ${c.name} | DB 中 ${inDb ? '✓ 存在' : '✗ 缺失'}`)
  }

  console.log('\n=== 3. CapabilityRegistry 注册情况 ===')
  try {
    const caps = await prisma.capabilityRegistration.findMany({
      where: { capabilityId: { startsWith: 'connector:' } },
      select: { capabilityId: true, workspaceId: true, version: true, displayName: true },
    })
    console.log(`已注册的 connector capability: ${caps.length}`)
    for (const c of caps) {
      console.log(`  - ${c.capabilityId} | ws=${c.workspaceId} | v=${c.version} | ${c.displayName}`)
    }
  } catch (err: any) {
    console.log(`查询 CapabilityRegistration 失败: ${err.message}`)
  }

  console.log('\n=== 4. ApprovalCheckpoint 字段验证 ===')
  const cps = await prisma.approvalCheckpoint.findMany({
    where: { actionSummary: { contains: 'API冒烟-L4' } },
    select: {
      checkpointId: true,
      decision: true,
      automationLevel: true,
      riskLevel: true,
      triggerReason: true,
      actionSummary: true,
      expiresAt: true,
      requestedAt: true,
    },
    orderBy: { requestedAt: 'desc' },
    take: 3,
  })
  for (const cp of cps) {
    console.log(`  checkpointId=${cp.checkpointId}`)
    console.log(`    decision=${cp.decision} | automationLevel=${cp.automationLevel} | riskLevel=${cp.riskLevel}`)
    console.log(`    triggerReason=${cp.triggerReason}`)
    console.log(`    actionSummary=${cp.actionSummary}`)
    console.log(`    requestedAt=${cp.requestedAt.toISOString()} | expiresAt=${cp.expiresAt.toISOString()}`)
  }

  console.log('\n=== 5. 残留冒烟测试数据 ===')
  const residues = await prisma.connector.findMany({
    where: {
      OR: [
        { name: { contains: '冒烟测试' } },
        { name: { contains: 'API冒烟' } },
      ],
    },
    select: { id: true, name: true, workspaceId: true, createdAt: true },
  })
  console.log(`残留: ${residues.length}`)
  for (const r of residues) {
    console.log(`  - ${r.id} | ${r.name} | ws=${r.workspaceId} | createdAt=${r.createdAt.toISOString()}`)
  }
}

main().catch((err) => {
  console.error('诊断失败:', err)
  process.exit(1)
}).finally(async () => {
  await prisma.$disconnect()
})
