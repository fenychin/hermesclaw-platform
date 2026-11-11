#!/usr/bin/env tsx
/**
 * backfill-legacy-skill-md.ts  [遗留技能 SKILL.md 内容回填（2026-11-01）]
 *
 * 背景（/brain/skills 深度测试 P1 发现）：
 *   - 默认工作区 15 个 active 技能 skillMdContent 为 null（v1 种子时期产物 + 3 个
 *     intel 技能）。对话挂载链（chat-route-service systemContextAppend）在
 *     skillMdContent 为空时降级为单行 description，技能的完整执行规范从未进入
 *     system prompt —— 融合策略空转。
 *
 * 回填策略（两级）：
 *   1. HAND_WRITTEN：核心技能人工撰写的完整 SKILL.md（当前仅「多语种翻译」——
 *      用户显式在对话框使用的技能；其余遗留演示技能由 cleanup-skills-governance.ts
 *      规则 D 软删治理）。
 *   2. TEMPLATE：其余仍有绑定/未被治理覆盖的空内容技能，按 description/scenarios/
 *      inputSchema/outputSchema 确定性模板生成（与 SkillDetailPanel 兜底渲染同源）。
 *
 * 安全约束：
 *   - 仅回填 active 且 skillMdContent 为空的技能，幂等（已有内容跳过）
 *   - 同步写物理文件 .agents/skills/<name>/SKILL.md（对齐 POST /api/skills 行为，
 *     保证 GET /api/skills/[id]/file-content 文件树一致）；失败仅 warn 不阻断
 *   - 默认 dry-run；--execute 实际写库
 *   - 执行后写 maintenance.skills.md_backfill 审计留痕（§3.5 维护清理约定）
 *
 * 用法：
 *   pnpm --filter @hermesclaw/web exec tsx ../../prisma/backfill-legacy-skill-md.ts            # dry-run
 *   pnpm --filter @hermesclaw/web exec tsx ../../prisma/backfill-legacy-skill-md.ts --execute  # 实际执行
 *
 * 三域归属：Hermes 平台域（数据治理）
 * 退出码：0 — 成功（含 dry-run）；1 — 执行失败
 */
import 'dotenv/config'
import { PrismaClient } from '../apps/web/src/generated/prisma-v3/client'
import { PrismaPg } from '@prisma/adapter-pg'
import { Pool } from 'pg'
import * as fs from 'fs'
import * as path from 'path'

const connectionString = process.env['DATABASE_URL']
if (!connectionString || connectionString.trim() === '') {
  throw new Error('DATABASE_URL is required for governance scripts.')
}

const pool = new Pool({ connectionString, max: 2 })
const adapter = new PrismaPg(pool)
const prisma = new PrismaClient({ adapter, log: ['error', 'warn'] })

const EXECUTE = process.argv.includes('--execute')

/** 测试工作区前缀（与 cleanup-test-workspaces.ts 口径一致，不回填） */
const TEST_WS_PREFIXES = ['test-ws-', 'ws-l4-smoke-']

/** 手写完整 SKILL.md（frontmatter name 必须与 Skill.name 一致） */
const HAND_WRITTEN: Record<string, string> = {
  多语种翻译: `---
name: 多语种翻译
description: 支持 12 种外贸常用语言的精准翻译，保留行业术语与品牌调性
version: 4.1.0
---

# 多语种翻译

面向外贸全链路的双向翻译技能：产品描述、开发信、询盘回复、合同条款、物流通知等
商务文本的精准互译，保留行业术语一致性与品牌调性。

## 支持语种

英语（en）、西班牙语（es）、阿拉伯语（ar）、俄语（ru）、法语（fr）、德语（de）、
日语（ja）、韩语（ko）、葡萄牙语（pt）、意大利语（it）、泰语（th）、越南语（vi）。

## 执行要求

1. **术语一致性**：外贸术语按行业标准译法（如 FOB/CIF 贸易术语保留英文原文；
   "保温杯"译 insulated bottle / botella térmica / термос 等市场通用词，禁止直译字面）。
   原文出现品牌词、型号、SKU 编码时保持原样不译。
2. **品牌调性**：正式商务文本（开发信/合同/报价）使用正式语域；社媒/即时消息可口语化，
   但须在多个版本间保持同一品牌人称与语气。
3. **数字与单位**：数量、规格、金额按目标市场习惯格式化（如 500 ml / 500ml 按语种惯例），
   货币金额保留币种代码（USD/EUR），禁止自行换算汇率。
4. **结构对齐**：保持原文段落/列表结构；原文含表格时输出同结构表格。
5. **多版本输出**：重要承诺类文本（质保、交期、售后）提供「正式版 + 口语版」两个译本，
   并附术语选择说明。
6. **不确定标注**：原文歧义或文化敏感表述无法等值翻译时，以（待确认：…）标注，
   禁止静默取舍。

## 输出格式

- 先给译文（按语种分节，语种名加粗），必要时附「术语说明」要点列表（≤5 条）。
- 禁止输出翻译过程描述；除译文与术语说明外不添加无关内容。
`,
}

/** 模板回填：从 schema 字段确定性生成（与 SkillDetailPanel 兜底渲染同源口径） */
function buildTemplateSkillMd(skill: {
  name: string
  description: string | null
  version: string
  scenarios: string | null
  inputSchema: string | null
  outputSchema: string | null
  automationLevel: string | null
}): string {
  const parseJsonish = (raw: string | null): Record<string, unknown> | null => {
    if (!raw?.trim()) return null
    try {
      const v = JSON.parse(raw)
      return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
    } catch {
      return null
    }
  }
  const parseList = (raw: string | null): string[] => {
    if (!raw?.trim()) return []
    try {
      const v = JSON.parse(raw)
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
    } catch {
      return []
    }
  }
  const fieldsBlock = (label: string, schema: Record<string, unknown> | null): string => {
    const keys = schema ? Object.keys(schema) : []
    if (keys.length === 0) return `## ${label}\n\n（未定义）\n`
    const lines = keys.map((k) => `- \`${k}\`：${String(schema[k])}`).join('\n')
    return `## ${label}\n\n${lines}\n`
  }
  const scenarios = parseList(skill.scenarios)
  const scenarioBlock = scenarios.length
    ? scenarios.map((s) => `- ${s}`).join('\n')
    : '- 见技能描述'

  return `---
name: ${skill.name}
description: ${skill.description ?? ''}
version: ${skill.version}
---

# ${skill.name}

${skill.description ?? '（无描述）'}

## 适用场景

${scenarioBlock}

${fieldsBlock('输入规格', parseJsonish(skill.inputSchema))}
${fieldsBlock('输出规格', parseJsonish(skill.outputSchema))}
## 执行要求

1. 严格按上方输入/输出规格处理请求，禁止省略或自创字段。
2. 资料未覆盖的数字、日期、价格等事实标注「待确认」，禁止编造。
3. 自动化等级：${skill.automationLevel ?? 'L2'}（超出授权范围的动作须转人工确认）。
`
}

async function main() {
  console.log('='.repeat(64))
  console.log(`📝 遗留技能 SKILL.md 回填（mode: ${EXECUTE ? 'EXECUTE' : 'DRY-RUN'}）`)
  console.log('='.repeat(64))

  const skills = await prisma.skill.findMany({
    where: { status: 'active', OR: [{ skillMdContent: null }, { skillMdContent: '' }] },
    select: {
      id: true, name: true, workspaceId: true, version: true, description: true,
      scenarios: true, inputSchema: true, outputSchema: true, automationLevel: true,
    },
    orderBy: { name: 'asc' },
  })
  const inScope = skills.filter((s) => !TEST_WS_PREFIXES.some((p) => s.workspaceId.startsWith(p)))
  console.log(`📊 全库空内容 active 技能: ${skills.length} 条，非测试工作区内: ${inScope.length} 条\n`)

  let handWritten = 0
  let templated = 0
  let failed = 0
  const byWorkspace = new Map<string, number>()

  for (const s of inScope) {
    const content = HAND_WRITTEN[s.name] ?? buildTemplateSkillMd(s)
    const mode = HAND_WRITTEN[s.name] ? '手写' : '模板'
    console.log(`   - [${mode}] ${s.name} (${s.id})`)
    if (!EXECUTE) continue
    try {
      await prisma.skill.update({
        where: { id: s.id },
        data: { skillMdContent: content, updatedAt: new Date() },
      })
      // 同步物理文件（对齐 POST /api/skills persistSkillMdFile 行为；失败不阻断）
      try {
        const targetDir = path.join(process.cwd(), '.agents', 'skills', s.name)
        fs.mkdirSync(targetDir, { recursive: true })
        fs.writeFileSync(path.join(targetDir, 'SKILL.md'), content, 'utf-8')
      } catch (err) {
        console.warn(`   ⚠️ 物理文件写入失败（${s.name}）:`, err instanceof Error ? err.message : String(err))
      }
      if (HAND_WRITTEN[s.name]) handWritten += 1
      else templated += 1
      byWorkspace.set(s.workspaceId, (byWorkspace.get(s.workspaceId) ?? 0) + 1)
    } catch (err) {
      failed += 1
      console.error(`❌ 回填失败 ${s.name} (${s.id}):`, err instanceof Error ? err.message : String(err))
    }
  }

  if (!EXECUTE) {
    console.log(`\n💡 dry-run：计划回填 ${inScope.length} 条（手写 ${Object.keys(HAND_WRITTEN).length} 模板其余）。执行 --execute 生效。`)
    return
  }

  for (const [workspaceId, count] of byWorkspace) {
    await prisma.auditLog
      .create({
        data: {
          actor: 'system',
          action: 'maintenance.skills.md_backfill',
          targetType: 'skill',
          targetId: 'batch',
          workspaceId,
          detail: `遗留技能 SKILL.md 回填：手写 ${handWritten} 条 + 模板生成 ${templated} 条（修复对话挂载融合降级）`,
          riskLevel: 'low',
          status: failed > 0 ? 'failed' : 'success',
          contextSnapshot: { handWritten, templated, failed, executedAt: new Date().toISOString() },
        },
      })
      .catch((err: unknown) =>
        console.warn(`⚠️ 审计留痕失败（ws=${workspaceId.slice(0, 12)}）:`, err instanceof Error ? err.message : String(err)),
      )
  }

  const remainEmpty = await prisma.skill.count({
    where: { status: 'active', OR: [{ skillMdContent: null }, { skillMdContent: '' }] },
  })
  console.log('\n' + '='.repeat(64))
  console.log(`📋 执行完成: 手写 ${handWritten} 条 / 模板 ${templated} 条 / 失败 ${failed} 条`)
  console.log(`📊 剩余空内容 active 技能（含测试工作区）: ${remainEmpty} 条`)
  console.log('📝 已按工作空间写入 maintenance.skills.md_backfill 审计留痕')
  console.log('='.repeat(64))
}

main()
  .then(() => prisma.$disconnect().then(() => pool.end()))
  .catch((err) => {
    console.error('❌ 回填失败:', err instanceof Error ? err.message : String(err))
    prisma
      .$disconnect()
      .catch(() => undefined)
      .then(() => pool.end())
      .then(() => process.exit(1))
  })
