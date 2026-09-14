/**
 * 平台预装（vendored）技能 → Skill 表 物化服务
 *
 * 职责：把随仓库分发的内置第三方技能（.agents/skills/<name>/，含完整 SKILL.md
 * 与模板资产）物化为当前工作空间的 Skill 表记录，使三条既有链路无需任何前端
 * 改动即可见/可用：
 *   - 对话技能选择器（/api/skills，按 status!=inactive 查询，+ 菜单可勾选挂载）
 *   - chat-route-service 注入（P2 常驻目录：EXTERNAL 技能名称+描述常驻；
 *     P1 显式挂载：按 skillMdContent 注入 SKILL.md 全文）
 *   - 技能详情面板文件树（GET /api/skills/[id]/file-content 从磁盘读 SKILL.md
 *     与 references/assets 等附属文件）
 *
 * 设计要点（语义与 clawhub-sync.ts 对齐）：
 * 1. 幂等 upsert：以 (workspaceId, name) 复合唯一键为主键，重跑即重试。
 * 2. 来源标记：source=EXTERNAL（进入 P2 常驻插件目录并可在 + 菜单挂载），
 *    category 前缀固定 `vendored:` —— 特意不带 clawhub: 前缀，避免被
 *    clawhub 全量同步的下线清扫（deactivateMissingSkills 只清扫 clawhub: 类别）误伤。
 * 3. 不覆盖用户资产：同名记录若 category 不带 vendored: 前缀（用户自建 CUSTOM /
 *    平台 BUILTIN / clawhub 同步记录）一律跳过，交由用户自行处理。
 * 4. 不复活软删除：用户手动删除（status=inactive）的记录不再同步（删除意图优先）。
 * 5. 进程内缓存：同一工作空间只物化一次，缓存命中后零开销；
 *    仅全部技能物化成功才记入缓存，失败时下次对话自动重试。
 * 6. 永不抛错：单技能失败仅 warn 收集，静默降级，绝不阻断对话主链路。
 *
 * FIND-03 修复（2026-09-07）：
 * 7. 特性开关：默认关闭，需显式设置 VENDORED_SKILL_SYNC_ENABLED=true 才启用——
 *    避免部署机磁盘内容（尤其 SKILLS_ROOT 指向的可写目录）在无开关情况下
 *    静默成为工具指令注入源。
 * 8. 体积上限：SKILL.md 超过 MAX_VENDORED_SKILL_MD_BYTES（256KB）拒绝落库，
 *    防御异常磁盘内容被整段注入提示词/写库。
 * 9. 版本绑定：skillMdContent 的 SHA-256 前 12 位写入 Skill.version
 *    （vendored-<hash>），内容未变化时跳过写库（unchanged），内容可追溯。
 * 10. 审计留痕：created/updated 写 AuditLog（actor=system），物化行为可追溯。
 */
import * as fs from "node:fs/promises"
import * as fss from "node:fs"
import * as path from "node:path"
import { createHash } from "node:crypto"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { createSkillRecord, updateSkillRecord } from "@/lib/server/skills"
import { writeAuditLog } from "@/lib/server/audit"

/** vendored 同步记录的类别前缀（所有权标记） */
export const VENDORED_CATEGORY_PREFIX = "vendored:"

/** 特性开关 env：默认关闭，显式 "true" 才启用物化（FIND-03） */
export const VENDORED_SKILL_SYNC_ENV = "VENDORED_SKILL_SYNC_ENABLED"

/** SKILL.md 落库体积上限（256KB）：超限拒绝，防御异常磁盘内容（FIND-03） */
export const MAX_VENDORED_SKILL_MD_BYTES = 256 * 1024

export function isVendoredSkillSyncEnabled(): boolean {
  return process.env[VENDORED_SKILL_SYNC_ENV] === "true"
}

export interface VendoredSkillDefinition {
  /** 技能名（= 磁盘目录名 = SKILL.md frontmatter.name，frontmatter 可覆盖） */
  name: string
  /** frontmatter 解析失败时的兜底描述（P2 常驻目录展示用） */
  fallbackDescription: string
}

/**
 * 平台预装技能清单。
 *
 * guizang-ppt-skill：https://github.com/op7418/guizang-ppt-skill （歸藏），
 * 完整副本随仓库分发在 .agents/skills/guizang-ppt-skill/（SKILL.md +
 * assets/template.html + references/themes.md 等）。
 *
 * 对话侧默认风格约定：用户要求把（深度研究）报告转成 HTML 演示文稿/PPT 且
 * 未指定技能/插件/风格时，默认采用其 Style A「电子杂志 × 电子墨水」——
 * 该约束落在 agent-os chat-handler 的 HTML_GENERATION_SYSTEM_PROMPT
 * （FIND-02 修复后按交付型意图注入，PPT 请求命中交付词/围栏即注入）。
 */
export const VENDORED_SKILLS: VendoredSkillDefinition[] = [
  {
    name: "guizang-ppt-skill",
    fallbackDescription:
      "生成横向翻页网页 PPT（单 HTML 文件），含 WebGL 背景、章节幕封、数据大字报、图片网格等模板；提供 Style A「电子杂志 × 电子墨水」（默认）与 Style B「瑞士国际主义」两种视觉基调。",
  },
]

/**
 * 解析 vendored 技能目录。
 * 候选策略与 [id]/file-content 路由的 getSkillDirectory 对齐（cwd 与 cwd/.. 双候选，
 * 兼容不同启动目录），可选 SKILLS_ROOT 环境变量注入。
 */
export function resolveVendoredSkillDir(name: string): string | null {
  const candidates = [
    path.join(process.cwd(), ".agents", "skills", name),
    path.join(process.cwd(), "..", ".agents", "skills", name),
  ]
  const skillsRoot = process.env.SKILLS_ROOT
  if (skillsRoot) {
    candidates.push(path.join(skillsRoot, name))
  }
  for (const candidate of candidates) {
    try {
      if (fss.existsSync(candidate) && fss.statSync(candidate).isDirectory()) {
        return candidate
      }
    } catch {
      // 单个候选探测异常（权限等）不致命，继续下一个
    }
  }
  return null
}

/**
 * 极简 frontmatter 解析：仅取 name/description 单行标量值（覆盖 guizang 等
 * vendored 技能的实际 frontmatter 形态）；无围栏或解析失败返回空对象。
 */
export function parseSkillMdFrontmatter(content: string): {
  name?: string
  description?: string
} {
  if (!content) return {}
  const normalized = content.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n")
  if (!normalized.startsWith("---")) return {}
  const end = normalized.indexOf("\n---", 3)
  if (end === -1) return {}
  const block = normalized.slice(3, end)
  const result: { name?: string; description?: string } = {}
  for (const rawLine of block.split("\n")) {
    const match = /^(name|description):\s*(.*)$/.exec(rawLine.trim())
    if (match) {
      const value = match[2].trim().replace(/^["']|["']$/g, "")
      if (match[1] === "name") result.name = value
      else result.description = value
    }
  }
  return result
}

/** 进程内缓存：已全部物化成功的工作空间（成功才记入，失败下次对话重试） */
const ensuredWorkspaces = new Set<string>()

/** 测试辅助：清空进程内缓存 */
export function resetVendoredSyncCacheForTests(): void {
  ensuredWorkspaces.clear()
}

/**
 * 确保平台预装技能已物化到指定工作空间的 Skill 表。
 *
 * 触发时机：chat-route-service 对话进入技能注入段前调用（FIND-03 修复后为
 * 后台 fire-and-forget，不在请求热路径 await）。
 * 前置条件：特性开关 VENDORED_SKILL_SYNC_ENABLED=true（默认关闭，直接返回）。
 * 首次调用执行磁盘读取 + 幂等 upsert（毫秒级）；之后进程内缓存命中直接返回。
 * 任何失败仅 warn，不抛错、不阻断对话。
 */
export async function ensureVendoredSkillsForWorkspace(
  workspaceId: string
): Promise<void> {
  if (!isVendoredSkillSyncEnabled()) return
  if (!workspaceId || ensuredWorkspaces.has(workspaceId)) return
  logger.info("[vendored-skill-sync] 特性开关已启用，开始物化预装技能", { workspaceId })

  let allOk = true
  for (const def of VENDORED_SKILLS) {
    try {
      const outcome = await materializeVendoredSkill(workspaceId, def)
      if (outcome === "created" || outcome === "updated") {
        logger.info(`[vendored-skill-sync] 预装技能已${outcome === "created" ? "创建" : "刷新"}: ${def.name}`, {
          workspaceId,
          name: def.name,
        })
      }
    } catch (err) {
      allOk = false
      logger.warn("[vendored-skill-sync] 预装技能物化失败（下次对话重试）", {
        workspaceId,
        name: def.name,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }
  if (allOk) {
    ensuredWorkspaces.add(workspaceId)
  }
}

type MaterializeOutcome = "created" | "updated" | "conflict" | "skipped" | "no_source" | "too_large" | "unchanged"

/** 计算 vendored 副本内容版本标识：SHA-256 前 12 位（内容绑定，可追溯） */
function skillContentVersion(content: string | undefined): string {
  if (!content) return "vendored-nocontent"
  const hash = createHash("sha256").update(content).digest("hex").slice(0, 12)
  return `vendored-${hash}`
}

/**
 * 物化单个 vendored 技能：磁盘读 SKILL.md → 解析 frontmatter → 按
 * (workspaceId, name) 幂等 upsert。单技能失败由调用方捕获，不中断清单。
 *
 * FIND-03：SKILL.md 超 256KB 拒绝落库；created/updated 写 AuditLog 留痕；
 * 内容哈希绑定到 Skill.version，内容未变化时跳过写库。
 */
async function materializeVendoredSkill(
  workspaceId: string,
  def: VendoredSkillDefinition
): Promise<MaterializeOutcome> {
  const dir = resolveVendoredSkillDir(def.name)
  if (!dir) {
    logger.warn(`[vendored-skill-sync] 未找到技能目录: ${def.name}（跳过）`)
    return "no_source"
  }

  let skillMdContent: string | undefined
  try {
    const raw = await fs.readFile(path.join(dir, "SKILL.md"))
    if (raw.byteLength > MAX_VENDORED_SKILL_MD_BYTES) {
      logger.warn(`[vendored-skill-sync] SKILL.md 超过体积上限，拒绝落库: ${def.name}`, {
        workspaceId,
        name: def.name,
        bytes: raw.byteLength,
        maxBytes: MAX_VENDORED_SKILL_MD_BYTES,
      })
      return "too_large"
    }
    skillMdContent = raw.toString("utf-8")
  } catch (err) {
    logger.warn(`[vendored-skill-sync] 读取 SKILL.md 失败: ${def.name}`, {
      error: err instanceof Error ? err.message : String(err),
    })
  }

  const meta = skillMdContent ? parseSkillMdFrontmatter(skillMdContent) : {}
  const name = meta.name || def.name
  // P2 常驻目录按一行一条展示 description，做防御性截断
  const description = (meta.description || def.fallbackDescription).slice(0, 300)
  const version = skillContentVersion(skillMdContent)

  const existing = await prisma.skill.findUnique({
    where: { workspaceId_name: { workspaceId, name } },
    select: { id: true, category: true, source: true, status: true, version: true },
  })

  if (!existing) {
    await createSkillRecord({
      workspaceId,
      name,
      description,
      version,
      category: `${VENDORED_CATEGORY_PREFIX}builtin`,
      source: "EXTERNAL",
      skillMdContent,
      isValid: true,
    })
    void writeAuditLog({
      actor: "system",
      action: "skill.vendored.materialized",
      targetType: "skill",
      targetId: name,
      detail: `vendored 预装技能物化创建: ${name} (${version})`,
      riskLevel: "low",
      workspaceId,
      contextSnapshot: { name, version, source: "EXTERNAL", category: `${VENDORED_CATEGORY_PREFIX}builtin` },
    }).catch(() => {})
    return "created"
  }

  // 所有权判定：仅 vendored 类别记录允许被本通道刷新；
  // 用户自建（CUSTOM）/平台内置（BUILTIN）/clawhub 同步记录不覆盖。
  const vendoredOwned = (existing.category ?? "").startsWith(VENDORED_CATEGORY_PREFIX)
  if (!vendoredOwned) {
    return "conflict"
  }
  // 用户手动删除的记录不复活（删除意图优先，与 clawhub 全量同步语义一致）
  if (existing.status === "inactive") {
    return "skipped"
  }
  // 内容未变化：跳过写库（版本哈希相同，幂等零开销）
  if (existing.version === version) {
    return "unchanged"
  }

  // 幂等刷新：vendored 副本升级（SKILL.md 更新）后自动传播到已有记录
  await updateSkillRecord(existing.id, {
    id: existing.id,
    description,
    version,
    skillMdContent,
  })
  void writeAuditLog({
    actor: "system",
    action: "skill.vendored.materialized",
    targetType: "skill",
    targetId: existing.id,
    detail: `vendored 预装技能物化刷新: ${name} ${existing.version} → ${version}`,
    riskLevel: "low",
    workspaceId,
    contextSnapshot: { name, previousVersion: existing.version, version },
  }).catch(() => {})
  return "updated"
}
