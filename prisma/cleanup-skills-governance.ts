#!/usr/bin/env tsx
/**
 * cleanup-skills-governance.ts  [技能库数据链路连通闭环治理（2026-10-30）]
 *
 * 用途：清理 Skill 表中与【行业包、企业诊断罗盘】属性无关、无效、重复、高风险的
 *       技能记录。配合 /brain/skills 页面「从 Runtime 同步」入口退役——该入口
 *       曾把 clawhub 第三方技能（开发者个人效率类：tdd / code-review / grilling
 *       等）批量灌入技能库，与外贸行业包 / 诊断罗盘技能资产混杂。
 *
 * 清理范围（4 类，全部为软删 status→inactive，禁止物理删除，可随时恢复）：
 *   A. clawhub:* 类别 —— Runtime 全量同步灌入的第三方技能（含 bundled 与
 *      workspace 类别）。入口已退役，这些记录成为孤儿资产。
 *   B. external:* 类别 —— 外部 MCP 连接器技能（ext-notion-mcp / ext-slack-mcp），
 *      涉及外部系统 IO，高风险且与行业包无关。
 *   C. custom:对话沉淀 类别 —— 对话沉淀自动生成的 sediment-* 技能，
 *      内容为单次会话答案粘贴，非可复用技能资产。
 *   D. 遗留中文演示技能（v1 种子时期产物，已被行业包技能取代/重复）：
 *      报价生成 / 多语种翻译 / 开发信写作 / 客户画像构建 / 询盘分析 /
 *      邮件分类与路由 / 产品描述生成 / 竞品价格监控 / 展会线索整理 /
 *      合同条款审查 / 市场调研报告 / 物流追踪与预警
 *
 * 安全约束：
 *   - 仅软删（status→inactive），不物理删除（§3.2.1 Graceful Deprecation，
 *     保留审计与 SkillBinding 引用可回溯）
 *   - 已绑定智能体（SkillBinding 存在）的记录自动跳过并告警——防止打断执行链
 *   - 幂等：已 inactive 的记录跳过；重复执行零副作用
 *   - 严格 dry-run 模式（默认）：仅打印清理计划，不写库
 *   - 执行后按工作空间写入 maintenance.skills.cleanup 审计留痕（§3.5 维护清理约定）
 *
 * 用法：
 *   pnpm --filter @hermesclaw/web exec tsx ../../prisma/cleanup-skills-governance.ts                # dry-run（默认）
 *   pnpm --filter @hermesclaw/web exec tsx ../../prisma/cleanup-skills-governance.ts --execute      # 实际执行
 *
 * 三域归属：Hermes 平台域（数据治理）
 *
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

/** D 类：遗留中文演示技能精确名单（v1 种子时期产物，已被行业包技能取代）
 *  2026-11-01：移除「多语种翻译」——该技能由 backfill-legacy-skill-md.ts 回填了
 *  完整 SKILL.md，转为维护中技能，不再属于待治理资产。 */
const LEGACY_CN_SKILL_NAMES = [
  '报价生成',
  '开发信写作',
  '客户画像构建',
  '询盘分析',
  '邮件分类与路由',
  '产品描述生成',
  '竞品价格监控',
  '展会线索整理',
  '合同条款审查',
  '市场调研报告',
  '物流追踪与预警',
] as const

interface CleanupRule {
  key: string
  reason: string
  where: Record<string, unknown>
}

const RULES: CleanupRule[] = [
  {
    key: 'A. clawhub:* 同步灌入技能',
    reason: '「从 Runtime 同步」入口已退役，第三方技能成为孤儿资产',
    where: { category: { startsWith: 'clawhub:' } },
  },
  {
    key: 'B. external:* 外部 MCP 连接器技能',
    reason: '外部系统 IO 高风险，且与行业包 / 诊断罗盘无关',
    where: { category: { startsWith: 'external:' } },
  },
  {
    key: 'C. custom:对话沉淀 自动生成技能',
    reason: '单次会话答案粘贴，非可复用技能资产',
    where: { category: 'custom:对话沉淀' },
  },
  {
    key: 'D. 遗留中文演示技能（v1 种子）',
    reason: '已被外贸行业包 / 诊断罗盘技能取代，重复资产',
    where: { name: { in: [...LEGACY_CN_SKILL_NAMES] } },
  },
]

async function main() {
  console.log('='.repeat(64))
  console.log(`🧹 技能库治理清理（mode: ${EXECUTE ? 'EXECUTE' : 'DRY-RUN'}）`)
  console.log('='.repeat(64))

  const totalAll = await prisma.skill.count()
  console.log(`📊 Skill 表总数: ${totalAll}\n`)

  /** 收集待软删记录（去重，规则间可能重叠） */
  const targets = new Map<
    string,
    { id: string; name: string; source: string; category: string | null; workspaceId: string; status: string; rules: string[] }
  >()

  for (const rule of RULES) {
    const rows = await prisma.skill.findMany({
      where: { ...rule.where, status: { not: 'inactive' } },
      select: { id: true, name: true, source: true, category: true, workspaceId: true, status: true },
    })
    console.log(`规则 ${rule.key} → 命中 ${rows.length} 条（${rule.reason}）`)
    for (const r of rows) {
      const existing = targets.get(r.id)
      if (existing) existing.rules.push(rule.key)
      else targets.set(r.id, { ...r, rules: [rule.key] })
    }
  }

  if (targets.size === 0) {
    console.log('\n✅ 无需清理：无命中记录（或全部已下线）')
    return
  }

  // 绑定守卫：被智能体绑定的记录跳过（防止打断执行链）
  const bound = await prisma.skillBinding.findMany({
    where: { skillId: { in: [...targets.keys()] } },
    select: { skillId: true },
  })
  const boundIds = new Set(bound.map((b) => b.skillId))

  const executable = [...targets.values()].filter((t) => !boundIds.has(t.id))
  const skipped = targets.size - executable.length

  console.log('\n📋 清理计划:')
  for (const t of executable) {
    console.log(
      `   - [${t.source}/${t.category ?? '-'}] ${t.name}  (ws=${t.workspaceId.slice(0, 12)}  规则: ${t.rules.join(' + ')})`,
    )
  }
  if (skipped > 0) {
    console.log(`\n⚠️  跳过 ${skipped} 条（存在 SkillBinding 绑定，需先解绑）:`)
    for (const t of targets.values()) {
      if (boundIds.has(t.id)) console.log(`   - ${t.name} (${t.id})`)
    }
  }

  const byWorkspace = new Map<string, number>()
  for (const t of executable) {
    byWorkspace.set(t.workspaceId, (byWorkspace.get(t.workspaceId) ?? 0) + 1)
  }

  if (!EXECUTE) {
    console.log(
      `\n💡 dry-run 模式：计划软删 ${executable.length} 条、跳过 ${skipped} 条。执行 --execute 生效。`,
    )
    return
  }

  let deactivated = 0
  let failed = 0
  for (const t of executable) {
    try {
      await prisma.skill.update({
        where: { id: t.id },
        data: { status: 'inactive', updatedAt: new Date() },
      })
      deactivated += 1
    } catch (err) {
      failed += 1
      console.error(`❌ 软删失败 ${t.name} (${t.id}):`, err instanceof Error ? err.message : String(err))
    }
  }

  // 审计留痕（§3.5 维护清理约定）：按工作空间写入 maintenance.skills.cleanup
  const executedAt = new Date().toISOString()
  for (const [workspaceId, count] of byWorkspace) {
    try {
      await prisma.auditLog.create({
        data: {
          actor: 'system',
          action: 'maintenance.skills.cleanup',
          targetType: 'skill',
          targetId: 'batch',
          workspaceId,
          detail: `技能库治理清理：软删 ${count} 条与行业包/诊断罗盘无关、无效、重复、高风险的技能记录（clawhub 灌入/外部MCP/对话沉淀/遗留演示）`,
          riskLevel: 'medium',
          status: failed > 0 ? 'failed' : 'success',
          contextSnapshot: {
            deactivated: count,
            failed,
            skipped,
            rules: RULES.map((r) => r.key),
            executedAt,
          },
        },
      })
    } catch (err) {
      console.warn(
        `⚠️  写入审计留痕失败（ws=${workspaceId.slice(0, 12)}）:`,
        err instanceof Error ? err.message : String(err),
      )
    }
  }

  const remainingActive = await prisma.skill.count({ where: { status: { not: 'inactive' } } })
  console.log('\n' + '='.repeat(64))
  console.log(`📋 执行完成: 软删 ${deactivated} 条 / 失败 ${failed} 条 / 跳过（绑定守卫）${skipped} 条`)
  console.log(`📊 剩余 active 技能: ${remainingActive} 条`)
  console.log('📝 已按工作空间写入 maintenance.skills.cleanup 审计留痕')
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
