#!/usr/bin/env tsx
/**
 * backfill-support-ops-skills.ts  [客服/运营技能包落库补登（2026-11-01）]
 *
 * 根因（/brain/skills 客服/运营两域为空）：
 *   v3.00.25.10 批次（commit ede93a7c）新增 8 个客服/运营 ft-* 技能文件
 *   （.agents/skills/ft-*），但 seed 此后未重跑，且 seed-skills.ts 的
 *   BUILTIN_CATEGORY_MAP 不含它们 → Skill 表从未落库 → 页面客服域 0 项、
 *   运营域仅 document-parsing 1 项（按关键词计分偶然命中）。
 *
 * 修复：
 *   1. seed-skills.ts 新增 BUILTIN_DOMAIN_TAG_MAP（8 个技能 → support/ops 显式
 *      岗位标签），toSkillDbRecord 落库 category 为 `岗位:<domain> / foreign-trade:<role>`
 *      —— skill-taxonomy.classifySkill 优先级 1 确定性命中四域，不再依赖
 *      关键词启发式（logistics-tracking 等描述跨域词技能靠计分会误落行业增强）。
 *   2. 本脚本扫描 .agents/skills/ft-*（经 seed-skills 既有解析链），将 DB 缺失的
 *      ft-* 技能补登到 default 工作区（与既有 13 个 ft-* 同库同款）。
 *
 * 安全约束：
 *   - 幂等：仅补登 DB 中不存在的 skill-ft-* id；已存在的一律跳过（不覆盖）
 *   - 默认 dry-run；--execute 实际执行
 *   - 执行后写 maintenance.skills.support_ops_backfill 审计留痕（§3.5）
 *
 * 用法：
 *   pnpm --filter @hermesclaw/web exec tsx ../../prisma/backfill-support-ops-skills.ts            # dry-run
 *   pnpm --filter @hermesclaw/web exec tsx ../../prisma/backfill-support-ops-skills.ts --execute  # 实际执行
 *
 * 三域归属：Hermes 平台域（数据治理）
 * 退出码：0 — 成功（含 dry-run）；1 — 执行失败
 */
import 'dotenv/config'
import { PrismaClient } from '../apps/web/src/generated/prisma-v3/client'
import { PrismaPg } from '@prisma/adapter-pg'
import { Pool } from 'pg'
import { foreignTradeSkillTemplates, toSkillDbRecord, BUILTIN_DOMAIN_TAG_MAP } from './seed-skills'

const connectionString = process.env['DATABASE_URL']
if (!connectionString || connectionString.trim() === '') {
  throw new Error('DATABASE_URL is required for governance scripts.')
}

const pool = new Pool({ connectionString, max: 2 })
const adapter = new PrismaPg(pool)
const prisma = new PrismaClient({ adapter, log: ['error', 'warn'] })

const EXECUTE = process.argv.includes('--execute')

/** 补登目标工作区（与 seed.ts ADMIN_SANDBOX_WORKSPACE_ID 及既有 13 个 ft-* 技能同库） */
const TARGET_WORKSPACE_ID = 'default'

async function main() {
  console.log('='.repeat(64))
  console.log(`🌱 客服/运营技能包落库补登（mode: ${EXECUTE ? 'EXECUTE' : 'DRY-RUN'}）`)
  console.log('='.repeat(64))
  console.log(`📂 磁盘扫描到 ft-* 技能模板: ${foreignTradeSkillTemplates.length} 个`)

  const candidates = foreignTradeSkillTemplates.filter((t) => BUILTIN_DOMAIN_TAG_MAP[t.commandName])
  console.log(`🎯 带域标签的客服/运营技能: ${candidates.length} 个\n`)

  const toCreate: Array<{ skillId: string; data: ReturnType<typeof toSkillDbRecord>; commandName: string }> = []
  for (const tmpl of candidates) {
    const skillId = `skill-${tmpl.commandName}`
    const existing = await prisma.skill.findUnique({ where: { id: skillId }, select: { id: true } })
    if (existing) {
      console.log(`   ⏭  已存在，跳过: ${skillId}`)
      continue
    }
    toCreate.push({ skillId, data: toSkillDbRecord(tmpl), commandName: tmpl.commandName })
  }

  console.log(`\n📋 补登计划（${toCreate.length} 条，目标工作区 ${TARGET_WORKSPACE_ID}）:`)
  for (const { skillId, data } of toCreate) {
    console.log(`   + ${skillId.padEnd(28)} ${data.category}`)
  }

  if (!EXECUTE) {
    console.log(`\n💡 dry-run：计划补登 ${toCreate.length} 条。执行 --execute 生效。`)
    return
  }

  let created = 0
  let failed = 0
  for (const { skillId, data } of toCreate) {
    try {
      await prisma.skill.create({
        data: { id: skillId, workspaceId: TARGET_WORKSPACE_ID, ...data },
      })
      created += 1
      console.log(`   ✅ ${skillId}`)
    } catch (err) {
      failed += 1
      console.error(`   ❌ ${skillId}:`, err instanceof Error ? err.message : String(err))
    }
  }

  if (toCreate.length > 0) {
    await prisma.auditLog
      .create({
        data: {
          actor: 'system',
          action: 'maintenance.skills.support_ops_backfill',
          targetType: 'skill',
          targetId: 'batch',
          workspaceId: TARGET_WORKSPACE_ID,
          detail: `客服/运营技能包落库补登：新增 ${created} 条（带 岗位: 显式域标签），失败 ${failed} 条`,
          riskLevel: 'low',
          status: failed > 0 ? 'failed' : 'success',
          contextSnapshot: {
            created,
            failed,
            skills: toCreate.map((c) => c.skillId),
            executedAt: new Date().toISOString(),
          },
        },
      })
      .catch((err: unknown) =>
        console.warn('⚠️ 审计留痕失败:', err instanceof Error ? err.message : String(err)),
      )
  }

  console.log('\n' + '='.repeat(64))
  console.log(`📋 执行完成: 补登 ${created} 条 / 失败 ${failed} 条`)
  console.log('='.repeat(64))
}

main()
  .then(() => prisma.$disconnect().then(() => pool.end()))
  .catch((err) => {
    console.error('❌ 补登失败:', err instanceof Error ? err.message : String(err))
    prisma
      .$disconnect()
      .catch(() => undefined)
      .then(() => pool.end())
      .then(() => process.exit(1))
  })
