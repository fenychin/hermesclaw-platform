/**
 * 连接器板块修复脚本
 *
 * 修复事项:
 * 1. 将 13 条 REAL_CONNECTORS upsert 到 DB（含 config.registryType 等字段）
 * 2. 注册到 CapabilityVersion（即 CapabilityRegistry 真实表名）
 * 3. 清理残留冒烟测试数据
 *
 * 根因：seed.ts 中 ADMIN_PASSWORD 缺失导致 fail-fast，REAL_CONNECTORS 未写入 DB
 */
import 'dotenv/config'
import { createSeedPrisma } from '../prisma/seed-utils'
import { REAL_CONNECTORS } from '../apps/web/src/lib/server/connectors/real-connectors'
import {
  CONNECTOR_METADATA,
  buildConnectorInputSchema,
  buildConnectorOutputSchema,
} from '../apps/web/src/lib/server/connectors/connector-schema'
import { ADMIN_SANDBOX_WORKSPACE_ID } from '../apps/web/src/lib/server/system-workspace'

const prisma = createSeedPrisma()

// 连接器为演示资产：与 seed.ts 一致落 admin 个人沙箱（default 共享工作区已退役）
const WORKSPACE_ID = ADMIN_SANDBOX_WORKSPACE_ID

function buildConnectorConfig(c: typeof REAL_CONNECTORS[number]): any {
  return {
    authType: c.authType,
    riskLevel:
      c.requiredAutomationLevel === 'L3' || c.requiredAutomationLevel === 'L4'
        ? 'high'
        : c.requiredAutomationLevel === 'L2'
          ? 'medium'
          : 'low',
    requiresApproval: c.requiredAutomationLevel === 'L3' || c.requiredAutomationLevel === 'L4',
    applyUrl: c.credentialSource.applyUrl ?? null,
    docsUrl: c.credentialSource.docsUrl,
    applyHint: c.credentialSource.applyHint,
    envVars: c.credentialSource.envVars,
    registryType: c.registryType ?? null,
    credentialKind: c.credentialSource.kind,
    // 兼容 connector-registry.ts 的 getConnectorConfig 字段
    provider: 'openclaw-gateway',
    healthCheckUrl: null,
    requiredEnvVars: c.credentialSource.envVars.map((v) => v.key),
  }
}

async function upsertRealConnectors() {
  console.log('\n=== 1. Upsert 13 条 REAL_CONNECTORS ===')
  let created = 0
  let updated = 0
  for (const c of REAL_CONNECTORS) {
    const cfg = buildConnectorConfig(c)
    const result = await prisma.connector.upsert({
      where: { id: c.id },
      update: {
        name: c.name,
        iconEmoji: c.iconEmoji,
        description: c.description,
        category: c.category,
        source: c.source,
        packId: c.packId ?? null,
        requiredAutomationLevel: c.requiredAutomationLevel,
        permissions: JSON.stringify(c.permissions),
        config: cfg,
      },
      create: {
        id: c.id,
        workspaceId: WORKSPACE_ID,
        name: c.name,
        iconEmoji: c.iconEmoji,
        description: c.description,
        status: c.defaultStatus,
        category: c.category,
        source: c.source,
        packId: c.packId ?? null,
        requiredAutomationLevel: c.requiredAutomationLevel,
        permissions: JSON.stringify(c.permissions),
        usedByAgents: JSON.stringify([]),
        config: cfg,
      },
    })
    if (result.createdAt.getTime() === result.updatedAt.getTime()) {
      created++
    } else {
      updated++
    }
    console.log(`  ✓ ${c.id} | ${c.name} | ${c.category} | ${c.requiredAutomationLevel}`)
  }
  console.log(`新增 ${created} 条，更新 ${updated} 条`)
}

async function registerToCapabilityVersion() {
  console.log('\n=== 2. 注册 13 条 connector 到 CapabilityVersion ===')
  const connectorTypes = Object.keys(CONNECTOR_METADATA) as Array<keyof typeof CONNECTOR_METADATA>
  console.log(`待注册 connectorType 总数: ${connectorTypes.length}`)

  let registered = 0
  let skipped = 0
  for (const ct of connectorTypes) {
    const meta = CONNECTOR_METADATA[ct]
    if (!meta) {
      console.log(`  ✗ ${ct}: 元数据缺失`)
      continue
    }
    const capabilityId = `connector:${ct}`
    try {
      // 检查是否已注册
      const existing = await prisma.capabilityVersion.findFirst({
        where: { capabilityId, version: meta.defaultVersion },
      })
      if (existing) {
        skipped++
        console.log(`  ⊙ ${capabilityId}@${meta.defaultVersion} 已注册（跳过）`)
        continue
      }
      await prisma.capabilityVersion.create({
        data: {
          capabilityId,
          capabilityType: meta.capabilityType,
          version: meta.defaultVersion,
          workspaceId: WORKSPACE_ID,
          displayName: meta.displayName,
          description: meta.description,
          inputSchema: buildConnectorInputSchema(ct) as any,
          outputSchema: buildConnectorOutputSchema() as any,
          tags: JSON.stringify(meta.tags),
          status: 'active',
          changelog: `Unified registration based on §3.1.1 CapabilityRegistration — ${meta.description}`,
          publishedBy: 'fix-script',
        },
      })
      registered++
      console.log(`  ✓ ${capabilityId}@${meta.defaultVersion} 注册成功`)
    } catch (err: any) {
      console.log(`  ✗ ${capabilityId}: ${err.message}`)
    }
  }
  console.log(`新增 ${registered} 条，跳过 ${skipped} 条`)
}

async function cleanupResidues() {
  console.log('\n=== 3. 清理残留冒烟测试数据 ===')
  const residues = await prisma.connector.findMany({
    where: {
      OR: [
        { name: { contains: '冒烟测试' } },
        { name: { contains: 'API冒烟' } },
      ],
    },
    select: { id: true, name: true, workspaceId: true },
  })
  if (residues.length === 0) {
    console.log('  无残留')
    return
  }
  for (const r of residues) {
    await prisma.connector.delete({ where: { id: r.id } })
    console.log(`  ✓ 已删除: ${r.id} | ${r.name}`)
  }
}

async function verifyResult() {
  console.log('\n=== 4. 验证修复结果 ===')
  const all = await prisma.connector.findMany({
    where: { workspaceId: WORKSPACE_ID },
    orderBy: { category: 'asc' },
    select: {
      id: true,
      name: true,
      category: true,
      source: true,
      requiredAutomationLevel: true,
      packId: true,
      config: true,
    },
  })
  console.log(`DB 中 connector 总数: ${all.length}`)
  const realCount = all.filter((c) => c.id.startsWith('conn-real-')).length
  console.log(`REAL_CONNECTORS 数: ${realCount} (期望 13)`)
  const withRegistryType = all.filter((c) => {
    const cfg = c.config as any
    return cfg?.registryType
  }).length
  console.log(`带 registryType 的 connector 数: ${withRegistryType}`)

  const caps = await prisma.capabilityVersion.findMany({
    where: { capabilityId: { startsWith: 'connector:' } },
    select: { capabilityId: true, version: true, displayName: true, status: true },
  })
  console.log(`CapabilityVersion 中 connector:* 总数: ${caps.length}`)
  for (const c of caps) {
    console.log(`  - ${c.capabilityId}@${c.version} | ${c.displayName} | ${c.status}`)
  }
}

async function main() {
  console.log('============================================================')
  console.log('  连接器板块修复脚本')
  console.log('============================================================')
  await upsertRealConnectors()
  await registerToCapabilityVersion()
  await cleanupResidues()
  await verifyResult()
  console.log('\n✅ 修复完成')
}

main().catch((err) => {
  console.error('修复失败:', err)
  process.exit(1)
}).finally(async () => {
  await prisma.$disconnect()
})
