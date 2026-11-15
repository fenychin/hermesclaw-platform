/**
 * 外贸行业技能模板种子脚本
 * —— 读取 .claude/skills/ft-{name}/SKILL.md（Claude Code Skills 规范），
 *    解析 YAML frontmatter + Markdown 正文，写入 Prisma Skill 表。
 *
 * 所有 Skill 均遵循 Claude Code Skills 开放标准：
 *   https://code.claude.com/docs/zh-CN/skills
 *   https://agentskills.io
 *
 * 覆盖岗位：询盘分拣员 / 开发信撰写员 / 报价代理 / 客户跟进员 / 单证员 / 市场研究员
 *
 * 用法：
 *   pnpm seed:skills                       # 独立运行（幂等 upsert）
 *   pnpm exec tsx prisma/seed-skills.ts    # 等效
 */
import 'dotenv/config'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { createSeedPrisma } from './seed-utils'
import { stringifyJsonField } from '../apps/web/src/lib/api-utils'

const prisma = createSeedPrisma()

// ============================================================
// 类型定义 —— 与 Claude Code Skills frontmatter 对齐
// ============================================================

/** 从 SKILL.md 解析出的技能模板，字段对应 Claude Code Skills 规范 */
export interface ForeignTradeSkillTemplate {
  /** 技能名称（对应 SKILL.md frontmatter name） */
  name: string
  /** 所属行业（对应 SKILL.md frontmatter industry） */
  industry: 'foreign-trade'
  /** 对应岗位（对应 SKILL.md frontmatter role） */
  role: string
  /** 技能描述（对应 SKILL.md frontmatter description） */
  description: string
  /** Claude Code 授权工具列表（对应 SKILL.md frontmatter allowed-tools） */
  allowedTools: string[]
  /** 是否禁止模型自动调用（对应 SKILL.md frontmatter disable-model-invocation） */
  disableModelInvocation: boolean
  /** 能力清单 —— 对应 AGENTS.md §4.1 can_do */
  capabilities: string[]
  /** 约束清单 —— 对应 AGENTS.md §4.1 cannot_do + §4.5 安全护栏 */
  constraints: string[]
  /** 所需连接器 / 外部工具 */
  toolRequirements: string[]
  /** SKILL.md 所在目录名（即命令名，如 ft-inquiry-sorter） */
  commandName: string
  /** SKILL.md 完整原始文本 */
  skillMdContent?: string
}

/** Prisma Skill 表写入记录 */
export interface SkillDbRecord {
  name: string
  description: string
  version: string
  category: string
  source: string
  status: string
  inputSchema: string
  outputSchema: string
  usedByAgents: string
  scenarios: string
  skillMdContent?: string
}

// ============================================================
// 内置分类映射表 —— 将 ft-* 外贸技能重映射到 GENERATION/ANALYSIS/GENERAL 三类
// 设计依据:用户复盘指令「释放 OpenClaw 原有技能生态能力的基础上叠加行业 / 岗位 / 自定义技能」
//   - 保留 ft-* 的 foreign-trade:role 信息(写入 inputSchema.role)
//   - category 字段改为层级格式:"<BUILTIN_CATEGORY> / foreign-trade:<role>"
//   - page.tsx 按 " / " 切分首段作为分组键,自然落入三大分类
// ============================================================

export type BuiltinCategory = 'GENERATION' | 'ANALYSIS' | 'GENERAL'

/** ft-* 技能 → 内置分类映射 */
export const BUILTIN_CATEGORY_MAP: Record<string, BuiltinCategory> = {
  // GENERATION(生成类):产出文本/邮件/报价/PDF
  'ft-quote-generator': 'GENERATION',
  'ft-quotation-pdf': 'GENERATION',
  'ft-outreach-email': 'GENERATION',
  'ft-auto-reply': 'GENERATION',
  // ANALYSIS(分析类):分拣/分级/画像/竞品/成本/单证
  'ft-inquiry-sorter': 'ANALYSIS',
  'ft-inquiry-priority': 'ANALYSIS',
  'ft-inquiry-grading': 'ANALYSIS',
  'ft-competitor-analysis': 'ANALYSIS',
  'ft-cost-accounting': 'ANALYSIS',
  'ft-customer-profiling': 'ANALYSIS',
  'ft-document-parsing': 'ANALYSIS',
  // GENERAL(通用类):跟进/测试/流转
  'ft-follow-up-crm': 'GENERAL',
  'ft-ab-testing': 'GENERAL',
}

/**
 * ft-* 技能 → 四域显式岗位标签映射（2026-11-01 补登客服/运营技能包）
 *
 * 背景：v3.00.25.10 批次（commit ede93a7c）新增的 8 个客服/运营 ft-* 技能
 * （delay-soothing / logistics-tracking / review-invite / support-evidence-pack /
 *   ops-morning-brief / inventory-risk-radar / delivery-urge / sales-talk-extract）
 * 未在此表也未在 BUILTIN_CATEGORY_MAP 中，seed 后 category 落 `foreign-trade:<role>`
 * 裸格式，skill-taxonomy 关键词计分不稳定（如 logistics-tracking 描述中
 * 「物流」(ops) 与「客服」(support) 各 1 分，低于阈值落行业增强区），
 * 导致 /brain/skills 客服/运营两域长期为空。
 *
 * 修复：为客服/运营技能写入显式 `岗位:<domain>` 标签（与 agent-taxonomy
 * AGENT_POSITION_TAG_PREFIX 同协议），skill-taxonomy.classifySkill 优先级 1
 * 直接命中四域，不再依赖关键词启发式。分类值展示由 skillFunctionalCategory
 * 规整为 `foreign-trade:<role>`（隐藏内部标签）。
 */
export type SkillDomainTag = 'support' | 'ops'

export const BUILTIN_DOMAIN_TAG_MAP: Record<string, SkillDomainTag> = {
  // 客服域（support）：情绪降温 / 穿透查单 / 好评裂变 / 证据归集
  'ft-delay-soothing': 'support',
  'ft-logistics-tracking': 'support',
  'ft-review-invite': 'support',
  'ft-support-evidence-pack': 'support',
  // 运营域（ops）：经营早报 / 库存调度 / 交期催办 / 话术萃取
  'ft-ops-morning-brief': 'ops',
  'ft-inventory-risk-radar': 'ops',
  'ft-delivery-urge': 'ops',
  'ft-sales-talk-extract': 'ops',
}

/** 与 agent-taxonomy AGENT_POSITION_TAG_PREFIX 同值（该模块为前端纯函数层，避免反向依赖） */
const SKILL_POSITION_TAG_PREFIX = '岗位:'


/** 内置分类根技能模板 */
export interface BuiltinCategorySkillTemplate {
  /** 技能名称(对应 SKILL.md frontmatter name) */
  name: string
  /** 内置分类 */
  builtinCategory: BuiltinCategory
  /** 技能描述 */
  description: string
  /** Claude Code 授权工具列表 */
  allowedTools: string[]
  /** 能力清单 */
  capabilities: string[]
  /** 约束清单 */
  constraints: string[]
  /** 所需连接器 / 外部工具 */
  toolRequirements: string[]
  /** SKILL.md 所在目录名(即命令名) */
  commandName: string
  /** SKILL.md 完整原始文本 */
  skillMdContent?: string
}

// ============================================================
// Skill → Prisma 映射（单一事实来源，供 seed.ts 复用）
// ============================================================

/**
 * 将 ForeignTradeSkillTemplate 转换为 Prisma Skill 写入记录
 * —— 这是 Claude Code Skills 文件与数据库之间的唯一映射桥梁，
 *    seed-skills.ts 和 seed.ts 均通过此函数写入，避免重复逻辑。
 *
 * 内置分类重映射(2026-07-26):
 *   ft-* 技能的 category 从 `foreign-trade:<role>` 改为 `<BUILTIN_CATEGORY> / foreign-trade:<role>`
 *   保留原 role 信息,page.tsx 按 " / " 切分首段作为分组键落入三大分类
 *   未在 BUILTIN_CATEGORY_MAP 中的 ft-* 技能保留原 category 格式(向后兼容)
 */
export function toSkillDbRecord(tmpl: ForeignTradeSkillTemplate): SkillDbRecord {
  const builtinCategory = BUILTIN_CATEGORY_MAP[tmpl.commandName]
  // 2026-11-01：客服/运营技能带显式岗位标签（四域确定性归类的单一事实源，
  // skill-taxonomy.classifySkill 优先级 1 直接命中），优先级高于内置三分类
  const domainTag = BUILTIN_DOMAIN_TAG_MAP[tmpl.commandName]
  const category = domainTag
    ? `${SKILL_POSITION_TAG_PREFIX}${domainTag} / foreign-trade:${tmpl.role}`
    : builtinCategory
      ? `${builtinCategory} / foreign-trade:${tmpl.role}`
      : `foreign-trade:${tmpl.role}`
  return {
    name: tmpl.name,
    description: tmpl.description,
    version: 'v1.0.0',
    category,
    source: 'EXTERNAL',
    status: 'active',
    inputSchema: stringifyJsonField({
      role: tmpl.role,
      capabilities: tmpl.capabilities,
      commandName: tmpl.commandName,
      allowedTools: tmpl.allowedTools,
      builtinCategory: builtinCategory ?? null,
      domainTag: domainTag ?? null,
    }),
    outputSchema: stringifyJsonField({
      constraints: tmpl.constraints,
      disableModelInvocation: tmpl.disableModelInvocation,
    }),
    usedByAgents: stringifyJsonField([]),
    scenarios: stringifyJsonField(tmpl.toolRequirements),
    skillMdContent: tmpl.skillMdContent,
  }
}

/**
 * 将 BuiltinCategorySkillTemplate 转换为 Prisma Skill 写入记录
 * —— 用于 GENERATION/ANALYSIS/GENERAL 三类内置根技能的分类占位与能力注册。
 *    source='BUILTIN' 表示内置不可删除,disable-model-invocation:true 表示
 *    根技能不直接执行(仅作为分类入口与能力说明)。
 */
export function toBuiltinCategorySkillDbRecord(tmpl: BuiltinCategorySkillTemplate): SkillDbRecord {
  return {
    name: tmpl.name,
    description: tmpl.description,
    version: 'v1.0.0',
    category: tmpl.builtinCategory,
    source: 'BUILTIN',
    status: 'active',
    inputSchema: stringifyJsonField({
      role: tmpl.builtinCategory,
      capabilities: tmpl.capabilities,
      commandName: tmpl.commandName,
      allowedTools: tmpl.allowedTools,
      isCategoryRoot: true,
    }),
    outputSchema: stringifyJsonField({
      constraints: tmpl.constraints,
      disableModelInvocation: true,
    }),
    usedByAgents: stringifyJsonField([]),
    scenarios: stringifyJsonField(tmpl.toolRequirements),
    skillMdContent: tmpl.skillMdContent,
  }
}

// ============================================================
// SKILL.md 解析器
// ============================================================

/** 技能扫描目录 */
const SKILLS_DIR = path.resolve(__dirname, '../.claude/skills')

/**
 * 解析 SKILL.md 的 YAML frontmatter 与 Markdown 正文
 * 遵循 Claude Code Skills 规范：https://code.claude.com/docs/zh-CN/skills
 */
function parseSkillMd(raw: string): {
  frontmatter: Record<string, string>
  body: string
} {
  // 匹配 --- ... --- 包裹的 YAML frontmatter
  const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
  if (!fmMatch) {
    return { frontmatter: {}, body: raw }
  }

  const frontmatter: Record<string, string> = {}
  for (const line of fmMatch[1].split(/\r?\n/)) {
    const kv = line.match(/^([\w-]+):\s*(.*)$/)
    if (kv) {
      // 2026-11-01：去除 YAML 标量值包裹引号（客服/运营技能包 description 带
      // 双引号，旧解析器如实落库导致页面展示引号；此改动幂等无副作用）
      frontmatter[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, '')
    }
  }

  return { frontmatter, body: fmMatch[2].trim() }
}

/**
 * 从 Markdown 正文中提取指定标题下的无序列表项
 */
function extractListItems(body: string, headingPattern: RegExp): string[] {
  const sectionMatch = body.match(headingPattern)
  if (!sectionMatch) return []

  // 从标题后截取到下一个 ## 标题或文档末尾
  const sectionStart = (sectionMatch.index ?? 0) + sectionMatch[0].length
  const rest = body.slice(sectionStart)
  const nextHeading = rest.match(/^## /m)
  const section = nextHeading ? rest.slice(0, nextHeading.index) : rest

  const items: string[] = []
  for (const line of section.split(/\r?\n/)) {
    const item = line.match(/^[-*]\s+(.+)$/)
    if (item) {
      items.push(item[1].trim())
    }
  }
  return items
}

/**
 * 解析 allowed-tools 字段（YAML 中为空格分隔的工具名或行内数组）
 */
function parseAllowedTools(raw: string | undefined): string[] {
  if (!raw) return []
  // 空格分隔或 YAML 行内数组 [a, b, c]
  if (raw.startsWith('[')) {
    return raw
      .replace(/[\[\]]/g, '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  }
  return raw.split(/\s+/).filter(Boolean)
}

// ============================================================
// 从 .claude/skills/ 加载所有外贸技能
// ============================================================

/**
 * 扫描 .claude/skills/ft-{name}/ 目录，解析每个 SKILL.md 文件，
 * 返回符合 Claude Code Skills 规范的 ForeignTradeSkillTemplate 列表。
 *
 * 异常安全：单个文件读取失败不会中断整体扫描，跳过异常 Skill 并输出警告。
 */
export function loadForeignTradeSkills(skillsDir?: string): ForeignTradeSkillTemplate[] {
  const dir = skillsDir ?? SKILLS_DIR

  try {
    if (!fs.existsSync(dir)) {
      console.warn(`⚠ 技能目录不存在：${dir}`)
      return []
    }

    const entries = fs.readdirSync(dir, { withFileTypes: true })
    const templates: ForeignTradeSkillTemplate[] = []

    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      // 仅处理外贸技能目录（ft- 前缀）
      if (!entry.name.startsWith('ft-')) continue

      const mdPath = path.join(dir, entry.name, 'SKILL.md')
      if (!fs.existsSync(mdPath)) {
        console.warn(`⚠ 跳过 ${entry.name}：缺少 SKILL.md`)
        continue
      }

      // 读取文件，失败时跳过单个 Skill 而非崩溃
      let raw: string
      try {
        raw = fs.readFileSync(mdPath, 'utf-8')
      } catch (err) {
        console.warn(`⚠ 跳过 ${entry.name}：读取 SKILL.md 失败 — ${(err as Error).message}`)
        continue
      }

      const { frontmatter, body } = parseSkillMd(raw)

      // 仅处理外贸行业的技能
      if (frontmatter['industry'] !== 'foreign-trade') continue

      const capabilities = extractListItems(body, /^##\s+能力清单\s*\(can_do\)/m)
      const constraints = extractListItems(body, /^##\s+约束条件\s*\(cannot_do\)/m)
      const toolRequirements = extractListItems(body, /^##\s+所需工具\s*[\/／]\s*连接器/m)

      templates.push({
        name: frontmatter['name'] ?? entry.name,
        industry: 'foreign-trade',
        role: frontmatter['role'] ?? '未知岗位',
        description: frontmatter['description'] ?? '',
        allowedTools: parseAllowedTools(frontmatter['allowed-tools']),
        disableModelInvocation: frontmatter['disable-model-invocation'] === 'true',
        capabilities,
        constraints,
        toolRequirements,
        commandName: entry.name,
        skillMdContent: raw,
      })
    }

    return templates
  } catch (err) {
    // 整体扫描失败（如权限不足），输出错误但返回空数组而非崩溃
    console.error(`❌ 扫描技能目录失败：${(err as Error).message}`)
    return []
  }
}

// ============================================================
// 导出：所有已加载的外贸技能模板（供 seed.ts 引用）
// ============================================================
export const foreignTradeSkillTemplates = loadForeignTradeSkills()

// ============================================================
// 从 .claude/skills/ 加载内置分类根技能(generation-/analysis-/general-)
// ============================================================

/** 内置分类前缀 → BuiltinCategory 映射 */
const BUILTIN_CATEGORY_PREFIX_MAP: Record<string, BuiltinCategory> = {
  'generation-': 'GENERATION',
  'analysis-': 'ANALYSIS',
  'general-': 'GENERAL',
}

/**
 * 扫描 .claude/skills/ 下以 generation- / analysis- / general- 为前缀的目录,
 * 解析每个 SKILL.md,返回 BuiltinCategorySkillTemplate 列表。
 *
 * 与 loadForeignTradeSkills 的差异:
 *   - 前缀过滤:generation-/analysis-/general-(而非 ft-)
 *   - industry 校验:builtin(而非 foreign-trade)
 *   - 不解析 disable-model-invocation(根技能恒为 true)
 *
 * 异常安全:单个文件读取失败跳过,不中断整体扫描。
 */
export function loadBuiltinCategorySkills(skillsDir?: string): BuiltinCategorySkillTemplate[] {
  const dir = skillsDir ?? SKILLS_DIR

  try {
    if (!fs.existsSync(dir)) {
      console.warn(`⚠ 技能目录不存在:${dir}`)
      return []
    }

    const entries = fs.readdirSync(dir, { withFileTypes: true })
    const templates: BuiltinCategorySkillTemplate[] = []

    for (const entry of entries) {
      if (!entry.isDirectory()) continue

      // 识别内置分类前缀
      let builtinCategory: BuiltinCategory | null = null
      for (const [prefix, cat] of Object.entries(BUILTIN_CATEGORY_PREFIX_MAP)) {
        if (entry.name.startsWith(prefix)) {
          builtinCategory = cat
          break
        }
      }
      if (!builtinCategory) continue

      const mdPath = path.join(dir, entry.name, 'SKILL.md')
      if (!fs.existsSync(mdPath)) {
        console.warn(`⚠ 跳过 ${entry.name}:缺少 SKILL.md`)
        continue
      }

      let raw: string
      try {
        raw = fs.readFileSync(mdPath, 'utf-8')
      } catch (err) {
        console.warn(`⚠ 跳过 ${entry.name}:读取 SKILL.md 失败 — ${(err as Error).message}`)
        continue
      }

      const { frontmatter, body } = parseSkillMd(raw)

      // 仅处理内置分类的技能
      if (frontmatter['industry'] !== 'builtin') continue

      const capabilities = extractListItems(body, /^##\s+能力清单\s*\(can_do\)/m)
      const constraints = extractListItems(body, /^##\s+约束条件\s*\(cannot_do\)/m)
      const toolRequirements = extractListItems(body, /^##\s+所需工具\s*[\/／]\s*连接器/m)

      templates.push({
        name: frontmatter['name'] ?? entry.name,
        builtinCategory,
        description: frontmatter['description'] ?? '',
        allowedTools: parseAllowedTools(frontmatter['allowed-tools']),
        capabilities,
        constraints,
        toolRequirements,
        commandName: entry.name,
        skillMdContent: raw,
      })
    }

    return templates
  } catch (err) {
    console.error(`❌ 扫描内置分类技能目录失败:${(err as Error).message}`)
    return []
  }
}

// ============================================================
// 导出:所有已加载的内置分类根技能模板(供 seed.ts 引用)
// ============================================================
export const builtinCategorySkillTemplates = loadBuiltinCategorySkills()

// ============================================================
// 写入数据库（幂等 upsert）
// ============================================================
async function main() {
  console.log('🌱 Claude Code Skills → Prisma Skill 导入\n')
  console.log(`📂 扫描目录:${SKILLS_DIR}`)
  console.log(`📄 找到 ${foreignTradeSkillTemplates.length} 个外贸技能模板`)
  console.log(`📄 找到 ${builtinCategorySkillTemplates.length} 个内置分类根技能模板\n`)

  if (foreignTradeSkillTemplates.length === 0 && builtinCategorySkillTemplates.length === 0) {
    console.error('❌ 未找到任何 SKILL.md 文件,请检查 .claude/skills/ 目录')
    process.exit(1)
  }

  // 2026-11-05：Skill.workspaceId 为必填外键，本脚本此前漏带 → create/update 均触发
  // "Argument workspace is missing" 校验失败（生产实测）。与 backfill-support-ops-skills.ts
  // 的 TARGET_WORKSPACE_ID 对齐，默认 default，可用 SEED_WORKSPACE_ID 覆盖。
  const TARGET_WORKSPACE_ID = process.env.SEED_WORKSPACE_ID ?? 'default'
  const ws = await prisma.workspace.findUnique({ where: { id: TARGET_WORKSPACE_ID } })
  if (!ws) {
    console.error(`❌ 目标工作区不存在: ${TARGET_WORKSPACE_ID}（可用 SEED_WORKSPACE_ID 环境变量覆盖）`)
    process.exit(1)
  }
  console.log(`🏷️ 落库工作区: ${TARGET_WORKSPACE_ID}`)

  let created = 0
  let updated = 0

  // 1. 写入内置分类根技能(GENERATION/ANALYSIS/GENERAL)
  console.log('--- 内置分类根技能 ---')
  for (const tmpl of builtinCategorySkillTemplates) {
    const skillId = `skill-${tmpl.commandName}`
    const data = toBuiltinCategorySkillDbRecord(tmpl)

    const existing = await prisma.skill.findUnique({ where: { id: skillId } })
    if (existing) {
      await prisma.skill.update({ where: { id: skillId }, data: { ...data, workspaceId: TARGET_WORKSPACE_ID } })
      updated++
    } else {
      await prisma.skill.create({ data: { id: skillId, workspaceId: TARGET_WORKSPACE_ID, ...data } })
      created++
    }

    console.log(`  ${existing ? '🔄' : '✅'} ${tmpl.commandName} → ${skillId} [${tmpl.builtinCategory}]`)
  }

  // 2. 写入外贸技能(ft-*,带内置分类重映射)
  console.log('\n--- 外贸行业技能(ft-* 重映射到三大分类)---')
  for (const tmpl of foreignTradeSkillTemplates) {
    const skillId = `skill-${tmpl.commandName}`
    const data = toSkillDbRecord(tmpl)
    const builtinCat = BUILTIN_CATEGORY_MAP[tmpl.commandName]

    const existing = await prisma.skill.findUnique({ where: { id: skillId } })
    if (existing) {
      await prisma.skill.update({ where: { id: skillId }, data: { ...data, workspaceId: TARGET_WORKSPACE_ID } })
      updated++
    } else {
      await prisma.skill.create({ data: { id: skillId, workspaceId: TARGET_WORKSPACE_ID, ...data } })
      created++
    }

    const catLabel = builtinCat ? ` [${builtinCat}]` : ''
    console.log(`  ${existing ? '🔄' : '✅'} ${tmpl.commandName} → ${skillId}${catLabel}`)
  }

  // 按内置分类统计
  const catCounts = new Map<string, number>()
  for (const tmpl of builtinCategorySkillTemplates) {
    catCounts.set(tmpl.builtinCategory, (catCounts.get(tmpl.builtinCategory) ?? 0) + 1)
  }
  for (const tmpl of foreignTradeSkillTemplates) {
    const cat = BUILTIN_CATEGORY_MAP[tmpl.commandName] ?? '未分类'
    catCounts.set(cat, (catCounts.get(cat) ?? 0) + 1)
  }

  console.log(`\n✅ 导入完成!`)
  console.log(`   - 新增:${created} 条`)
  console.log(`   - 更新:${updated} 条`)
  console.log(`   - 合计:${foreignTradeSkillTemplates.length + builtinCategorySkillTemplates.length} 个 Claude Code Skills`)
  console.log(`\n   按内置分类分布:`)
  for (const [cat, count] of catCounts) {
    console.log(`     ${cat}:${count} 个技能`)
  }
}

// ============================================================
// 独立执行入口
// ============================================================
const runningDirectly =
  process.argv[1] &&
  (process.argv[1].endsWith('seed-skills.ts') || process.argv[1].endsWith('seed-skills'))

if (runningDirectly) {
  main()
    .then(async () => {
      await prisma.$disconnect()
    })
    .catch(async (e) => {
      console.error('❌ Seed skills 失败：', e)
      await prisma.$disconnect()
      process.exit(1)
    })
}
