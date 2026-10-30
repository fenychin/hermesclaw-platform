#!/usr/bin/env tsx
/**
 * backfill-diagnosis-skill-md.ts  [技能库数据链路连通闭环治理（2026-10-30）]
 *
 * 用途：为诊断罗盘「企业情报链」3 个仅有 YAML 源资产、缺失 SKILL.md 的技能回填
 *       skillMdContent。这 3 个技能均被智能体绑定（SkillBinding bind>=3），是对话
 *       挂载注入（chat-route-service 按 skillMdContent 注入 SKILL.md 全文）的高频
 *       消费方；缺失时注入层只能降级为一行 description 兜底，注入链路断裂。
 *
 * 内容来源：industry-packs/foreign-trade/skills/*.yaml（website-discovery /
 *           company-intelligence / social-footprint），逐字段忠实转写
 *           （inputSchema / outputContract / requiredCapabilities /
 *            requiresApprovalWhen / agentRole），不虚构能力。
 *
 * 安全约束：
 *   - 仅回填 skillMdContent 为空的记录（幂等：已有内容不覆盖）
 *   - 仅更新 status != 'inactive' 的记录
 *   - 同时落地 .SKILL.md 物理文件到行业包 skills 目录，与其他技能
 *     （yaml + SKILL.md 成对）资产结构对齐；manifest 签名为 detached
 *     Ed25519（仅覆盖 manifest.yaml 本体），新增未引用文件不影响校验
 *   - 写入 maintenance.skills.md_backfill 审计留痕
 *
 * 用法：
 *   pnpm --filter @hermesclaw/web exec tsx ../../prisma/backfill-diagnosis-skill-md.ts            # dry-run（默认）
 *   pnpm --filter @hermesclaw/web exec tsx ../../prisma/backfill-diagnosis-skill-md.ts --execute  # 实际回填
 */
import 'dotenv/config'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { PrismaClient } from '../apps/web/src/generated/prisma-v3/client'
import { PrismaPg } from '@prisma/adapter-pg'
import { Pool } from 'pg'

const EXECUTE = process.argv.includes('--execute')

const connectionString = process.env['DATABASE_URL']
if (!connectionString || connectionString.trim() === '') {
  throw new Error('DATABASE_URL is required for governance scripts.')
}

const pool = new Pool({ connectionString, max: 2 })
const adapter = new PrismaPg(pool)
const prisma = new PrismaClient({ adapter, log: ['error', 'warn'] })

const PROJECT_ROOT = path.resolve(__dirname, '..')
const PACK_SKILLS_DIR = path.join(PROJECT_ROOT, 'industry-packs', 'foreign-trade', 'skills')

interface BackfillEntry {
  /** DB 技能名（精确匹配） */
  displayName: string
  /** YAML 源资产文件名 */
  yamlFile: string
  /** 生成的 SKILL.md 物理落盘文件名 */
  mdFile: string
  /** SKILL.md 正文（frontmatter + 能力清单 + 约束条件 + 所需工具，逐字段转写自 YAML） */
  content: string
}

const ENTRIES: BackfillEntry[] = [
  {
    displayName: '企业官网发现',
    yamlFile: 'website-discovery.yaml',
    mdFile: 'website-discovery.SKILL.md',
    content: `---
name: 企业官网发现
description: "通过公开搜索引擎与候选域名启发式评分，为目标企业定位最可能匹配的官方网址。适用于外贸、制造业、SaaS 拓客等需要先确定「目标企业是谁」的场景。"
version: 1.0.0
industry: foreign-trade
role: 情报检索员
allowed-tools: WebSearch, WebFetch, Read
disable-model-invocation: false
---

# 企业官网发现

基于公司名 + 已知 hint，调用 OpenClaw 公开 connector capability，产出候选官网 URL 列表（带 score + 来源）。

## 能力清单 (can_do)

- 输入 companyName（必填），可选 knownDomains / region / languageHints / depth（quick|standard|deep）
- 产出 companyName / websiteCandidates（[{url, score, source}]）/ primaryWebsite / discoveryConfidence（0..1）
- 依赖公开能力：web.search（L0 公开搜索）、web.fetch（L0/L1 静态抓取）、entity.extract（实体抽取）

## 约束条件 (cannot_do)

- depth=deep 且 region 属于 {RU,IR,KP,SY} 时必须触发人工审批（requiresApprovalWhen）
- 不得抓取需登录/付费墙的页面，仅限公开来源
- 输出必须带 discoveryConfidence 置信度，低置信度不得直接作为唯一事实引用

## 所需工具 / 连接器

- web.search — 公开搜索引擎
- web.fetch — 静态网页抓取
- entity.extract — 域名/实体抽取
`,
  },
  {
    displayName: '企业公开情报抽取',
    yamlFile: 'company-intelligence.yaml',
    mdFile: 'company-intelligence.SKILL.md',
    content: `---
name: 企业公开情报抽取
description: "从企业官网、搜索引擎摘要、新闻页等公开来源抽取结构化企业情报，输出可被 CRM / 销售工作流直接消费的统一画像。"
version: 1.0.0
industry: foreign-trade
role: 企业情报分析师
allowed-tools: WebFetch, Read, Grep
disable-model-invocation: false
---

# 企业公开情报抽取

基于已抓取的官网 HTML / 文本，结构化抽取企业画像；输出 schema：knowledge/extraction/company-schema.json。

## 能力清单 (can_do)

- 输入 companyName（必填），可选 officialWebsite / rawHtml / rawText / sources / language
- 产出统一画像字段：companyName / officialWebsite / websiteCandidates / products / regions / contacts / socials / latestSignals / confidence / sources / extractedAt / schemaVersion
- 依赖公开能力：entity.extract（LLM/正则实体抽取）、web.fetch（rawHtml/rawText 为空时补充抓取）

## 约束条件 (cannot_do)

- 仅限公开来源，不得抽取需登录/付费墙/个人隐私数据
- 输出必须符合 company-schema.json 契约（outputSchemaRef），禁止自由发挥字段
- 置信度 confidence 低于阈值的结果必须显式标注，不得伪装为高置信事实

## 所需工具 / 连接器

- entity.extract — 实体抽取
- web.fetch — 补充抓取
- company-schema.json — 输出契约（knowledge/extraction/）
`,
  },
  {
    displayName: '企业社媒足迹采集',
    yamlFile: 'social-footprint.yaml',
    mdFile: 'social-footprint.SKILL.md',
    content: `---
name: 企业社媒足迹采集
description: "采集目标企业在 LinkedIn / X / Facebook / Instagram / YouTube / TikTok 等公开平台上的账号存在、近期动态、互动活跃度，输出结构化社媒画像。"
version: 1.0.0
industry: foreign-trade
role: 社媒情报官
allowed-tools: WebSearch, WebFetch, Read
disable-model-invocation: false
---

# 企业社媒足迹采集

枚举企业公开社交平台账号、近期内容、整体情感倾向；输出 schema：knowledge/extraction/social-schema.json。

## 能力清单 (can_do)

- 输入 companyName（必填），可选 officialWebsite / socialHints / depth（quick|standard|deep）/ region
- 产出 companyName / platforms / socialSignals / overallSentiment / confidence / sources / extractedAt / schemaVersion
- 依赖公开能力：web.search（平台内搜索）、web.fetch（公开页抓取）、entity.extract（@handle / 粉丝数 / 帖子抽取）

## 约束条件 (cannot_do)

- depth=deep 且 region 属于 {RU,IR,KP,SY} 时必须触发人工审批（requiresApprovalWhen）
- 不得采集非公开（需登录/好友关系）内容，不得绕过平台反爬限制
- 输出必须符合 social-schema.json 契约（outputSchemaRef）

## 所需工具 / 连接器

- web.search — 平台内搜索
- web.fetch — 公开页抓取
- entity.extract — 实体抽取
- social-schema.json — 输出契约（knowledge/extraction/）
`,
  },
]

async function main() {
  console.log('='.repeat(64))
  console.log(`🩹 诊断罗盘企业情报链 SKILL.md 回填（mode: ${EXECUTE ? 'EXECUTE' : 'DRY-RUN'}）`)
  console.log('='.repeat(64))

  let updated = 0
  let skippedHave = 0
  let missing = 0
  const touchedWorkspaces = new Set<string>()

  for (const entry of ENTRIES) {
    const yamlPath = path.join(PACK_SKILLS_DIR, entry.yamlFile)
    if (!fs.existsSync(yamlPath)) {
      console.warn(`⚠️  YAML 源资产不存在: ${yamlPath}`)
      missing++
      continue
    }

    const skills = await prisma.skill.findMany({
      where: { name: entry.displayName, status: { not: 'inactive' } },
      select: { id: true, workspaceId: true, skillMdContent: true },
    })
    if (skills.length === 0) {
      console.warn(`⚠️  数据库无 active 技能「${entry.displayName}」`)
      missing++
      continue
    }

    for (const skill of skills) {
      if (skill.skillMdContent && skill.skillMdContent.trim().length > 0) {
        skippedHave++
        console.log(`   ⏭️  「${entry.displayName}」(ws=${skill.workspaceId.slice(0, 12)}) 已有 SKILL.md，跳过（幂等）`)
        continue
      }
      if (!EXECUTE) {
        console.log(`   📝 [dry-run] 计划回填「${entry.displayName}」(ws=${skill.workspaceId.slice(0, 12)}) — ${entry.mdFile}`)
        continue
      }
      await prisma.skill.update({
        where: { id: skill.id },
        data: { skillMdContent: entry.content },
      })
      touchedWorkspaces.add(skill.workspaceId)
      updated++
      console.log(`   ✅ 已回填「${entry.displayName}」(ws=${skill.workspaceId.slice(0, 12)}) — ${entry.content.length} chars`)
    }

    // 物理落盘（与其他技能 yaml + SKILL.md 成对结构对齐）
    const mdPath = path.join(PACK_SKILLS_DIR, entry.mdFile)
    if (EXECUTE && !fs.existsSync(mdPath)) {
      fs.writeFileSync(mdPath, entry.content, 'utf-8')
      console.log(`   📄 物理落盘: ${entry.mdFile}`)
    }
  }

  if (EXECUTE && touchedWorkspaces.size > 0) {
    for (const workspaceId of touchedWorkspaces) {
      await prisma.auditLog.create({
        data: {
          actor: 'system',
          action: 'maintenance.skills.md_backfill',
          targetType: 'skill',
          targetId: 'batch',
          workspaceId,
          detail: `诊断罗盘企业情报链 SKILL.md 回填：${updated} 条（企业官网发现/企业公开情报抽取/企业社媒足迹采集），修复对话挂载注入链路缺源`,
          riskLevel: 'low',
          status: 'success',
          contextSnapshot: { updated, skippedHave, executedAt: new Date().toISOString() },
        },
      })
    }
    console.log('📝 已写入 maintenance.skills.md_backfill 审计留痕')
  }

  console.log(`\n📊 完成：回填 ${updated}，已有跳过 ${skippedHave}，未命中 ${missing}`)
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
