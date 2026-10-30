#!/usr/bin/env tsx
/**
 * seed-support-ops-skills.ts  [客服/运营域技能补齐（2026-10-30，四域 1+4 配备）]
 *
 * 背景：技能库四域分类后，客服域 0 技能、运营域仅 1 技能（document-parsing），
 *       与「主 Agent + 子 Agent 1+4」编队蓝图不匹配。经全网搜索（clawhub.ai
 *       等技能市场，搜索报告 2026-10-30），客服/运营专项技能由社区供给成熟、
 *       官方无现成（Anthropic/OpenClaw 官方仓库均无）。本批 8 个技能按市场
 *       候选的能力设计以外贸行业属性重写（借鉴场景与工具约定，不复制第三方
 *       内容），作为树内托管资产落 .agents/skills/，与前序 ft-* 技能同构。
 *
 * 技能清单（category 采用与智能体同协议的 `岗位:<domain> / <功能>` 显式标签，
 *            skill-taxonomy 按标签优先归四域，关键词计分为兜底）：
 *   客服域（岗位:support）
 *     - ft-logistics-tracking   穿透查单      → sup-lookup（含 ops-fulfill-monitor 可复用）
 *     - ft-delay-soothing       情绪降温      → sup-cooling（含 sup-smart-reply 可复用）
 *     - ft-support-evidence-pack 证据归集     → sup-evidence（Zendesk + 邮件双源）
 *     - ft-review-invite        好评裂变      → sup-review
 *   运营域（岗位:ops）
 *     - ft-inventory-risk-radar 产能库存调度   → ops-schedule
 *     - ft-delivery-urge        交期催办      → ops-urge（含 ops-fulfill-monitor 可复用）
 *     - ft-ops-morning-brief    经营早报      → ops-brief
 *     - ft-sales-talk-extract   话术萃取      → ops-coach（市场空白，自研补位）
 *
 * 安全约束：
 *   - 幂等 upsert（同 (workspaceId, name) 更新，不重复创建）
 *   - 不触碰既有技能；不物理删除
 *   - automationLevel 恒为 L2（建议执行）；补偿/发送类高危动作在 SKILL.md
 *     约束条件中声明须走审批
 *   - 物理文件缺失即跳过该技能（源资产为准）
 *
 * 用法：pnpm --filter @hermesclaw/web exec tsx ../../prisma/seed-support-ops-skills.ts
 */
import 'dotenv/config'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { PrismaClient } from '../apps/web/src/generated/prisma-v3/client'
import { PrismaPg } from '@prisma/adapter-pg'
import { Pool } from 'pg'
import { ADMIN_SANDBOX_WORKSPACE_ID } from '../apps/web/src/lib/server/system-workspace'

const connectionString = process.env['DATABASE_URL']
if (!connectionString || connectionString.trim() === '') {
  throw new Error('DATABASE_URL is required for seed scripts.')
}
const pool = new Pool({ connectionString, max: 2 })
const adapter = new PrismaPg(pool)
const prisma = new PrismaClient({ adapter, log: ['error', 'warn'] })

const PROJECT_ROOT = path.resolve(__dirname, '..')
const SKILLS_DIR = path.join(PROJECT_ROOT, '.agents', 'skills')

interface SeedSkillDef {
  name: string
  displayName: string
  category: string
  /** 绑定目标子智能体 templateId（仅 ws-admin 部署了编队） */
  agentTemplateIds: string[]
}

const SEED_SKILLS: SeedSkillDef[] = [
  { name: 'ft-logistics-tracking',    displayName: '物流轨迹穿透查单',  category: '岗位:support / 穿透查单',   agentTemplateIds: ['fleet-sub-sup-lookup', 'fleet-sub-ops-fulfill-monitor'] },
  { name: 'ft-delay-soothing',        displayName: '物流延迟安抚与智能应答', category: '岗位:support / 情绪降温', agentTemplateIds: ['fleet-sub-sup-cooling', 'fleet-sub-sup-smart-reply'] },
  { name: 'ft-support-evidence-pack', displayName: '客诉证据包归集',    category: '岗位:support / 证据归集',   agentTemplateIds: ['fleet-sub-sup-evidence'] },
  { name: 'ft-review-invite',         displayName: '好评裂变与评价邀约', category: '岗位:support / 好评裂变',  agentTemplateIds: ['fleet-sub-sup-review'] },
  { name: 'ft-inventory-risk-radar',  displayName: '库存风险雷达与补货计划', category: '岗位:ops / 产能与库存调度', agentTemplateIds: ['fleet-sub-ops-schedule'] },
  { name: 'ft-delivery-urge',         displayName: '交期三级催办',      category: '岗位:ops / 交期催办',      agentTemplateIds: ['fleet-sub-ops-urge'] },
  { name: 'ft-ops-morning-brief',     displayName: '经营早报驾驶舱',    category: '岗位:ops / 经营早报',      agentTemplateIds: ['fleet-sub-ops-brief'] },
  { name: 'ft-sales-talk-extract',    displayName: '销冠话术萃取',      category: '岗位:ops / 话术萃取',      agentTemplateIds: ['fleet-sub-ops-coach'] },
]

/** 目标工作区：管理员沙箱 + 个人工作区（ws-user- 前缀，与行业包技能分布一致） */
async function resolveTargetWorkspaces(): Promise<string[]> {
  const ids = new Set<string>([ADMIN_SANDBOX_WORKSPACE_ID])
  const personal = await prisma.workspace.findFirst({
    where: { id: { startsWith: 'ws-user-' } },
    select: { id: true },
  })
  if (personal) ids.add(personal.id)
  return [...ids]
}

function parseFrontmatter(raw: string): Record<string, string> {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (!match) return {}
  const fm: Record<string, string> = {}
  for (const line of match[1].split(/\r?\n/)) {
    const kv = line.match(/^([\w-]+):\s*(.*)$/)
    if (kv) fm[kv[1]] = kv[2].trim().replace(/^"|"$/g, '')
  }
  return fm
}

async function main() {
  console.log('='.repeat(64))
  console.log('🧩 客服/运营域技能补齐种子（四域 1+4 配备，8 项）')
  console.log('='.repeat(64))

  const workspaceIds = await resolveTargetWorkspaces()
  console.log(`目标工作区: ${workspaceIds.map((w) => w.slice(0, 12)).join(', ')}\n`)

  let created = 0
  let updated = 0
  let missing = 0

  for (const def of SEED_SKILLS) {
    const mdPath = path.join(SKILLS_DIR, def.name, 'SKILL.md')
    if (!fs.existsSync(mdPath)) {
      console.warn(`⚠️  源资产缺失，跳过: ${mdPath}`)
      missing++
      continue
    }
    const skillMdContent = fs.readFileSync(mdPath, 'utf-8')
    const fm = parseFrontmatter(skillMdContent)
    const description = fm.description ?? def.displayName

    for (const workspaceId of workspaceIds) {
      const existing = await prisma.skill.findUnique({
        where: { workspaceId_name: { workspaceId, name: def.name } },
        select: { id: true, status: true },
      })
      const data = {
        description,
        version: 'v1.0.0',
        category: def.category,
        source: 'EXTERNAL',
        status: 'active',
        isValid: true,
        automationLevel: 'L2',
        skillMdContent,
        inputSchema: JSON.stringify({
          role: def.category.split('/')[1]?.trim() ?? '',
          commandName: def.name,
          allowedTools: (fm['allowed-tools'] ?? '').split(',').map((t) => t.trim()).filter(Boolean),
          seededFrom: 'seed-support-ops-skills',
        }),
        outputSchema: JSON.stringify({ disableModelInvocation: false }),
        usedByAgents: '[]',
        scenarios: '[]',
      }
      if (existing) {
        await prisma.skill.update({ where: { id: existing.id }, data })
        updated++
        console.log(`   🔄 ${def.name} @ ${workspaceId.slice(0, 12)}（已更新）`)
      } else {
        // Skill.id 无默认值：管理员沙箱沿用 `skill-<name>` 惯例，其余工作区加后缀保证唯一
        const skillId =
          workspaceId === ADMIN_SANDBOX_WORKSPACE_ID
            ? `skill-${def.name}`
            : `skill-${def.name}-${workspaceId.slice(-6)}`
        await prisma.skill.create({
          data: { id: skillId, workspaceId, name: def.name, ...data },
        })
        created++
        console.log(`   ✅ ${def.name} @ ${workspaceId.slice(0, 12)}（新建）`)
      }
    }
  }

  console.log(`\n📊 完成：新建 ${created}，更新 ${updated}，缺失 ${missing}`)
  console.log('ℹ️  绑定：由脚本执行者按 agentTemplateIds 经 /api/agents/{id}/skill-bindings 完成（走治理门禁与审计）。')
}

main()
  .then(() => prisma.$disconnect().then(() => pool.end()))
  .catch((err) => {
    console.error('❌ 种子失败:', err instanceof Error ? err.message : String(err))
    prisma
      .$disconnect()
      .catch(() => undefined)
      .then(() => pool.end())
      .then(() => process.exit(1))
  })
