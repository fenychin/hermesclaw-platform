#!/usr/bin/env tsx
/**
 * cleanup-test-workspaces.ts  [测试工作区技能污染清理（2026-11-01）]
 *
 * 背景（/brain/skills 深度测试 P2-2 发现）：
 *   Skill 表共 415 条，其中约 370 条来自 E2E/冒烟测试产生的一次性工作区
 *   （test-ws-* / ws-l4-smoke-* 前缀），每区 12 条同名技能。虽按 workspaceId
 *   隔离不影响业务功能，但拖慢全表统计、污染运维视图。
 *
 * 清理策略（两级，保留审计完整性）：
 *   1. 物理删除测试工作区内的 Skill 记录（SkillBinding / ProjectSkillBinding
 *      按 schema onDelete: Cascade 自动清除）。测试数据非生产资产，软删仍会
 *      滞留全表；审计日志不涉及 Skill 行，无审计断链风险。
 *   2. 测试工作区本身**不物理删除**（AuditLog 等表以 Restrict 引用 Workspace，
 *      且 §3.5 审计日志禁止物理删除）→ 改为 status='archived' 软关闭，
 *      从活跃工作区列表隐去，保留全部审计轨迹可回溯。
 *
 * 安全约束：
 *   - 仅命中 id/name 匹配测试前缀的工作区；default 与真实用户工作空间（如
 *     ws-user-*）不受影响
 *   - 幂等：已清理的重复执行零副作用
 *   - 默认 dry-run；--execute 实际执行
 *   - 执行后写 maintenance.test_workspaces.cleanup 审计留痕（挂 default 工作区）
 *
 * 用法：
 *   pnpm --filter @hermesclaw/web exec tsx ../../prisma/cleanup-test-workspaces.ts            # dry-run
 *   pnpm --filter @hermesclaw/web exec tsx ../../prisma/cleanup-test-workspaces.ts --execute  # 实际执行
 *
 * 三域归属：Hermes 平台域（数据治理）
 * 退出码：0 — 成功（含 dry-run）；1 — 执行失败
 */
import 'dotenv/config'
import { PrismaClient } from '../apps/web/src/generated/prisma-v3/client'
import { PrismaPg } from '@prisma/adapter-pg'
import { Pool } from 'pg'

const connectionString = process.env['DATABASE_URL']
if (!connectionString || connectionString.trim() === '') {
  throw new Error('DATABASE_URL is required for governance scripts.')
}

const pool = new Pool({ connectionString, max: 2 })
const adapter = new PrismaPg(pool)
const prisma = new PrismaClient({ adapter, log: ['error', 'warn'] })

const EXECUTE = process.argv.includes('--execute')

/** 测试工作区识别规则：id 前缀（name 是测试时自动生成的 WS test-ws-* 形式） */
const TEST_WS_PREFIXES = ['test-ws-', 'ws-l4-smoke-']

function isTestWorkspace(ws: { id: string; name: string }): boolean {
  return TEST_WS_PREFIXES.some((p) => ws.id.startsWith(p) || ws.name.includes(p))
}

async function main() {
  console.log('='.repeat(64))
  console.log(`🧹 测试工作区技能污染清理（mode: ${EXECUTE ? 'EXECUTE' : 'DRY-RUN'}）`)
  console.log('='.repeat(64))

  const workspaces = await prisma.workspace.findMany({
    select: { id: true, name: true, status: true },
  })
  const testWs = workspaces.filter(isTestWorkspace)
  const keepWs = workspaces.filter((w) => !isTestWorkspace(w))
  console.log(`📊 工作区总数: ${workspaces.length}，测试工作区: ${testWs.length}，保留: ${keepWs.length}`)
  for (const w of keepWs) console.log(`   保留 → ${w.id}  ${w.name}  (${w.status})`)

  if (testWs.length === 0) {
    console.log('\n✅ 无测试工作区，无需清理')
    return
  }

  const testWsIds = testWs.map((w) => w.id)
  const skillCount = await prisma.skill.count({ where: { workspaceId: { in: testWsIds } } })
  const bindingCount = await prisma.skillBinding.count({
    where: { workspaceId: { in: testWsIds } },
  })
  const projectBindingCount = await prisma.projectSkillBinding.count({
    where: { workspaceId: { in: testWsIds } },
  })
  console.log(`\n📋 清理计划:`)
  console.log(`   - 物理删除测试工作区技能: ${skillCount} 条（绑定 ${bindingCount} + 项目绑定 ${projectBindingCount} 条级联清除）`)
  console.log(`   - 归档测试工作区: ${testWs.length} 个（status → archived，保留审计轨迹）`)

  if (!EXECUTE) {
    console.log('\n💡 dry-run：执行 --execute 生效。')
    return
  }

  // 1. 物理删除测试技能（SkillBinding/ProjectSkillBinding 级联）
  const delSkills = await prisma.skill.deleteMany({ where: { workspaceId: { in: testWsIds } } })
  console.log(`✅ 已删除技能 ${delSkills.count} 条`)

  // 2. 归档测试工作区（保留审计）
  const archived = await prisma.workspace.updateMany({
    where: { id: { in: testWsIds }, status: { not: 'archived' } },
    data: { status: 'archived' },
  })
  console.log(`✅ 已归档工作区 ${archived.count} 个`)

  await prisma.auditLog
    .create({
      data: {
        actor: 'system',
        action: 'maintenance.test_workspaces.cleanup',
        targetType: 'workspace',
        targetId: 'batch',
        workspaceId: 'default',
        detail: `测试工作区污染清理：删除 ${delSkills.count} 条测试技能（级联绑定），归档 ${archived.count} 个测试工作区（保留审计）`,
        riskLevel: 'medium',
        status: 'success',
        contextSnapshot: {
          deletedSkills: delSkills.count,
          archivedWorkspaces: archived.count,
          testWorkspaceIds: testWsIds,
          executedAt: new Date().toISOString(),
        },
      },
    })
    .catch((err: unknown) =>
      console.warn('⚠️ 审计留痕失败:', err instanceof Error ? err.message : String(err)),
    )

  const remainSkills = await prisma.skill.count()
  console.log('\n' + '='.repeat(64))
  console.log(`📋 执行完成: 删除技能 ${delSkills.count} 条，归档工作区 ${archived.count} 个`)
  console.log(`📊 Skill 表剩余总数: ${remainSkills} 条`)
  console.log('='.repeat(64))
}

main()
  .then(() => prisma.$disconnect().then(() => pool.end()))
  .catch((err) => {
    console.error('❌ 清理失败:', err instanceof Error ? err.message : String(err))
    prisma
      .$disconnect()
      .catch(() => undefined)
      .then(() => pool.end())
      .then(() => process.exit(1))
  })
