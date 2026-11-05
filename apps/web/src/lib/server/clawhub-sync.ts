/**
 * clawhub 技能物化服务（单技能按需通道）
 *
 * 职责：把 OpenClaw Runtime（clawhub）清单中的单个技能物化为当前工作空间的
 * Skill 表记录，供插件市场（clawhub-market.ts）按需安装 / 卸载使用。
 * 物化后的记录与既有两条 UI 链路自动共享：
 *   - /brain/skills 页面（useSkillStore → /api/skills）
 *   - 对话技能选择器（add-menu-popover → /api/skills/list）
 *   - 对话挂载注入（chat-route-service 按 skillMdContent 注入 SKILL.md 全文）
 *
 * ## 设计要点
 *
 * 1. 幂等 upsert：Skill 表存在 (workspaceId, name) 复合唯一约束，以 name 为
 *    物化主键（与 OpenClaw 执行器按技能名查找的语义一致）。
 * 2. 所有权标记：物化写入的记录 category 固定为 `clawhub:<上游 source>`，
 *    避免误改用户自建技能，并作为卸载通道的所有权校验依据。
 * 3. 不复活软删除：卸载（status=inactive）后的记录仅在用户显式安装时复活。
 * 4. 不覆盖用户资产：同名记录若为 CUSTOM/BUILTIN 来源且非 clawhub 类别，
 *    拒绝物化并计为 conflict。
 *
 * 2026-10-30（数据链路连通闭环治理）：
 *   移除全量同步通道 syncClawhubSkillsToWorkspace（含上游删除清扫
 *   deactivateMissingSkills）——「从 Runtime 同步」入口已从 /brain/skills
 *   退役，第三方技能资产改为插件市场单技能按需安装（保留本文件 install /
 *   uninstall 路径），避免不可控的批量灌入与 CLI 子进程长任务。
 */
import * as fs from "node:fs/promises"
import * as os from "node:os"
import * as path from "node:path"
import { prisma } from "@/lib/prisma"
import { applyClawhubPromptPatches } from "@/lib/server/clawhub-prompt-patches"
import { logger } from "@/lib/logger"
import {
  createGatewayClient,
  type GatewayClient,
  type ClawhubSkillMeta,
} from "@/lib/server/adapters/openclaw/gateway-client"
import { createSkillRecord, updateSkillRecord, deleteSkillRecord } from "@/lib/server/skills"
import { translateSkillDescription } from "@/lib/server/skill-descriptions-zh"

/** clawhub 物化记录的类别前缀（所有权标记） */
export const CLAWHUB_CATEGORY_PREFIX = "clawhub:"

/**
 * bundled（运行时内置）技能的固定类别。
 * 不透传上游 source（如 openclaw-bundled），避免内部实现词在 UI 分类中露出。
 */
export const CLAWHUB_BUNDLED_CATEGORY = `${CLAWHUB_CATEGORY_PREFIX}bundled`

/**
 * 与 install 路由一致的技能名安全约束（2026-11-02 放宽）。
 *
 * 上游存在 `Self-Improving + Proactive Agent` 这类带空格与 `+` 的合法技能名，
 * 旧口径会让它在安装/卸载链路直接失败（市场可见、装不上）。
 * 现口径：首字符必须字母/数字/CJK（禁前导 `-`/空格，防参数注入与路径穿越），
 * 后续允许字母/数字/CJK/下划线/连字符/空格/加号，总长 1-64。
 */
const SAFE_SKILL_NAME_RE = /^[a-zA-Z0-9一-鿿][a-zA-Z0-9一-鿿 _+-]{0,63}$/

/** 参考文件注入上限（文件数 / 单文件字符数 / 总字符数），防止注入体无界膨胀 */
const MAX_REFERENCE_FILES = 12
const MAX_REFERENCE_FILE_CHARS = 16_000
const MAX_REFERENCE_TOTAL_CHARS = 48_000

/**
 * 把技能目录内被 SKILL.md 引用的兄弟资源文件并入注入体。
 *
 * 背景（2026-11-02 插件数据链审查）：ClawHub 上游技能（tdd / teach / triage /
 * domain-modeling / codebase-design / prototype / setup-matt-pocock-skills /
 * self-improving / ppt-generator …）把格式模板、细则、渲染模板放在同目录的
 * 兄弟文件里（`.md` / `.html` / `.json` / `.yaml`），仅在 SKILL.md 正文提到
 * 文件名。旧安装链路只落 SKILL.md 全文，对话 `load_skill` 与斜杠命令注入后
 * 模型读不到这些文件 —— 技能「有形无实」。
 *
 * 这里在安装时读取技能目录内**真实存在**且被引用的文件，以
 * `## 参考文件（随插件一并注入）` 段落追加到 SKILL.md，使 DB 里的
 * `skillMdContent` 自包含（不依赖运行时磁盘路径即可在任意会话使用）。
 *
 * 安全与体积约束：
 *   - 只读 SKILL.md 中提到过的相对路径（不递归解析被追加文件）
 *   - 拒绝绝对路径与含 `..` 的路径；解析后必须仍位于技能目录内（防穿越）
 *   - 文件数 ≤ 12、单文件 ≤ 16k 字符、合计 ≤ 48k 字符
 */
async function appendReferenceFiles(
  skillMdContent: string,
  skillDir: string
): Promise<string> {
  const refs = new Set<string>()
  for (const m of skillMdContent.matchAll(
    /([A-Za-z0-9][A-Za-z0-9._\-/]{0,120}\.(?:md|html|json|yaml|yml))\b/gi
  )) {
    const file = m[1]
    if (file.toLowerCase() === "skill.md") continue
    if (file.startsWith("/") || file.includes("..")) continue
    refs.add(file)
  }
  if (refs.size === 0) return skillMdContent

  const rootDir = path.resolve(skillDir)
  let total = 0
  const parts: string[] = []
  for (const file of refs) {
    if (parts.length >= MAX_REFERENCE_FILES) break
    const fullPath = path.resolve(rootDir, file)
    // 防路径穿越：解析后必须仍在技能目录内
    if (fullPath !== rootDir && !fullPath.startsWith(rootDir + path.sep)) continue
    try {
      const stat = await fs.stat(fullPath)
      if (!stat.isFile() || stat.size > MAX_REFERENCE_FILE_CHARS * 4) continue
      const body = (await fs.readFile(fullPath, "utf-8")).trim()
      if (!body || body.length > MAX_REFERENCE_FILE_CHARS) continue
      if (total + body.length > MAX_REFERENCE_TOTAL_CHARS) continue
      total += body.length
      parts.push(`### ${file}\n\n${body}`)
    } catch {
      // 文件不存在 / 不可读 → 跳过（引用可能只是文档中的举例或 URL 片段）
    }
  }
  if (parts.length === 0) return skillMdContent

  return (
    `${skillMdContent.trimEnd()}\n\n` +
    `## 参考文件（随插件一并注入）\n\n` +
    `以下文件与 SKILL.md 同属本插件目录，已随安装并入本技能说明，可直接按路径引用：\n\n` +
    `${parts.join("\n\n")}\n`
  )
}

/** upsert 行为选项 */
interface UpsertOptions {
  /**
   * inactive 记录处理：默认 false 跳过不复活——用户删除意图优先；
   * 单技能安装（true）视为用户显式安装意图，复活并刷新。
   */
  reviveInactive?: boolean
}

/**
 * 物化单个技能：skills info 取 SKILL.md 物理路径 → 读全文 → 按
 * (workspaceId, name) 幂等 upsert（与插件市场安装共用路径，语义零漂移）。
 *
 * overrides（仓库直装通道专用，2026-10-30）：
 *   - name：DB 物化名覆盖（仓库 slug，与 ref/搜索/卸载全链路一致）——
 *     CLI 落盘的 SKILL.md frontmatter name 可能与仓库 slug 不同
 *     （如 slug=ppt / frontmatter name=ppt-generator），runtime 清单按
 *     frontmatter name 收录，DB 若沿用会与仓库视角永久错位。
 *   - skillMdContent：直读落盘文件的全文（绕过 runtime 清单延迟）。
 */
async function upsertClawhubSkill(
  workspaceId: string,
  gateway: GatewayClient,
  meta: ClawhubSkillMeta,
  opts: UpsertOptions = {},
  overrides: { name?: string; skillMdContent?: string } = {}
): Promise<UpsertOutcome> {
  const name = overrides.name ?? meta.name
  try {
    if (!SAFE_SKILL_NAME_RE.test(name)) {
      return { outcome: "failed", name, error: `插件名不合法: ${name}` }
    }

    // skills info → SKILL.md 绝对路径 → 读取全文（对话挂载注入的数据源）。
    // 仓库直装可经 overrides 直供全文；信息读取失败时仅同步元数据，不阻断整体。
    let skillMdContent = overrides.skillMdContent
    if (!skillMdContent) {
      try {
        const info = await gateway.showSkill(name)
        if (info.filePath) {
          skillMdContent = await fs.readFile(info.filePath, "utf-8")
          // 平台工具适配补丁（如 web_fetch → navigate + extract_text）
          skillMdContent = applyClawhubPromptPatches(name, skillMdContent)
          // 同目录被引用的兄弟资源一并并入（见 appendReferenceFiles）
          skillMdContent = await appendReferenceFiles(
            skillMdContent,
            path.dirname(info.filePath)
          )
        }
      } catch (infoErr) {
        logger.warn(
          `[clawhub-sync] 读取技能源失败（仅同步元数据）: ${name}: ` +
            `${infoErr instanceof Error ? infoErr.message : String(infoErr)}`
        )
      }
    }

    const shared = {
      // 简介中文化：内置技能按名映射中文说明，未命中回退上游原文
      description: translateSkillDescription(name, meta.description ?? ""),
      version: "v1.0.0",
      // bundled 技能归类固定内置类别（不透传上游 source 词），来源归入「内置」
      category: meta.bundled
        ? CLAWHUB_BUNDLED_CATEGORY
        : `${CLAWHUB_CATEGORY_PREFIX}${meta.source ?? "unknown"}`,
      source: meta.bundled ? "BUILTIN" : "EXTERNAL",
      skillMdContent,
      isValid: meta.eligible,
      // 2026-11-05 市场口径修正：仅显式安装（reviveInactive=true，用户点「安装」）
      // 写入安装来源标记；周期同步物化行（对话挂载清单用）不写标记——
      // 市场清单 installed 只认标记行，未安装的目录条目不再显示「已安装」。
      // 更新为部分字段更新，不会抹掉既有标记；卸载（inactive）后标记保留、
      // 重装（reviveInactive）时重写。
      ...(opts.reviveInactive ? { zipPath: "clawhub:install" as const } : {}),
    }

    const existing = await prisma.skill.findUnique({
      where: { workspaceId_name: { workspaceId, name } },
      select: { id: true, category: true, source: true, status: true },
    })

    if (!existing) {
      await createSkillRecord({ workspaceId, name, ...shared })
      return { outcome: "created", name }
    }

    // 所有权判定：clawhub 类别或 EXTERNAL 来源的记录允许被物化刷新；
    // 用户自建（CUSTOM）/平台内置（BUILTIN）同名记录不覆盖。
    const syncOwned =
      (existing.category ?? "").startsWith(CLAWHUB_CATEGORY_PREFIX) ||
      existing.source === "EXTERNAL"
    if (!syncOwned) {
      return { outcome: "conflict", name }
    }
    // 本地已手动删除的记录默认不复活（用户删除意图优先于上游存在性）；
    // 仅显式安装（reviveInactive=true）视为用户重新安装意图，复活并刷新
    if (existing.status === "inactive" && !opts.reviveInactive) {
      return { outcome: "skipped", name }
    }

    await updateSkillRecord(existing.id, { id: existing.id, ...shared, status: "active" })
    return { outcome: "updated", name }
  } catch (err) {
    return { outcome: "failed", name, error: err instanceof Error ? err.message : String(err) }
  }
}

type UpsertOutcome =
  | { outcome: "created" | "updated" | "conflict" | "skipped"; name: string }
  | { outcome: "failed"; name: string; error: string }

// ============================================================
// 单技能按需安装 / 卸载（Phase 6 市场化通道，供 /api/plugins/clawhub/* 使用）
// ============================================================

export type ClawhubInstallOutcome =
  | "created"
  | "updated"
  | "conflict"
  | "blocked"
  | "not_found"
  | "failed"

export interface ClawhubInstallResult {
  outcome: ClawhubInstallOutcome
  name: string
  /** created / updated 时回填的 Skill 记录 id */
  skillId?: string
  error?: string
}

export type ClawhubUninstallOutcome =
  | "uninstalled"
  | "not_installed"
  | "conflict"
  | "failed"

export interface ClawhubUninstallResult {
  outcome: ClawhubUninstallOutcome
  name: string
  error?: string
}

/**
 * 按需安装单个 clawhub 技能（市场通道）。
 *
 * 先经运行时清单核对（上游存在性、bundled/disabled 过滤，不信任客户端传参），
 * 再复用物化路径 upsertClawhubSkill（reviveInactive=true：用户显式安装可
 * 复活已卸载记录）。
 */
export async function installClawhubSkill(
  workspaceId: string,
  name: string,
  gateway?: GatewayClient
): Promise<ClawhubInstallResult> {
  if (!SAFE_SKILL_NAME_RE.test(name)) {
    return { outcome: "failed", name, error: `技能名不合法: ${name}` }
  }
  const gw = gateway ?? createGatewayClient()

  let meta: ClawhubSkillMeta | undefined
  try {
    const list = await gw.listSkills()
    meta = list.skills.find((m) => m.name === name)
  } catch (err) {
    return {
      outcome: "failed",
      name,
      error: `读取运行时技能清单失败: ${err instanceof Error ? err.message : String(err)}`,
    }
  }
  if (!meta || !meta.name) {
    return { outcome: "not_found", name }
  }
  // 内置技能不单独安装；上游已停用不安装
  if (meta.bundled || meta.disabled) {
    return {
      outcome: "blocked",
      name,
      error: meta.bundled ? "内置（bundled）技能不支持单独安装" : "上游已停用该技能",
    }
  }

  const outcome = await upsertClawhubSkill(workspaceId, gw, meta, { reviveInactive: true })
  if (outcome.outcome === "failed") {
    return { outcome: "failed", name, error: outcome.error }
  }
  if (outcome.outcome === "created" || outcome.outcome === "updated") {
    const record = await prisma.skill.findUnique({
      where: { workspaceId_name: { workspaceId, name } },
      select: { id: true },
    })
    return { outcome: outcome.outcome, name, skillId: record?.id }
  }
  if (outcome.outcome === "conflict") {
    return { outcome: "conflict", name }
  }
  // reviveInactive=true 下 skipped 不可达，防御性兜底
  return { outcome: "failed", name, error: "安装结果异常" }
}

/**
 * 从 ClawHub 外接仓库安装插件（2026-10-30 仓库动态化通道）。
 *
 * 链路：openclaw skills install @owner/slug（ClawHub 下载落盘，上游已做安全初审）
 *   → 定位落盘 SKILL.md（输出路径解析 / 技能目录探测），读 frontmatter 真名与全文
 *   → 清单匹配真名取 meta（runtime 清单按 frontmatter name 收录，可能与 slug 不同；
 *     匹配不到时用磁盘信息构造，容忍清单同步延迟）
 *   → upsert 物化：DB 名统一用仓库 slug（与 ref/搜索/卸载全链路一致），
 *     SKILL.md 全文直读落盘文件（不受清单延迟影响）。
 *
 * 注意：CLI 安装失败也返回 exit 0（如 ClawHub 404 时仅输出错误行），成功与否
 * 以「能否定位并读取落盘 SKILL.md」为准。
 *
 * 2026-11-01 无 CLI 降级通道：OpenClaw CLI 不可用（dev 环境 spawn ENOENT 等）时，
 * 直连 clawhub.ai 公开搜索 API 取插件元数据，构建来源可溯的技能说明（技能型注入口径，
 * 与外部插件适配器一致）并复用同一 upsert 物化路径——保证每个仓库插件都可完美安装。
 */
export async function installClawhubSkillFromRepo(
  workspaceId: string,
  slug: string,
  ref: string,
  gateway?: GatewayClient
): Promise<ClawhubInstallResult> {
  if (!SAFE_SKILL_NAME_RE.test(slug)) {
    return { outcome: "failed", name: slug, error: `插件名不合法: ${slug}` }
  }
  if (!ref || !ref.startsWith("@")) {
    return { outcome: "failed", name: slug, error: `非法的 ClawHub 插件 ref: ${ref}（应为 @owner/slug）` }
  }
  const gw = gateway ?? createGatewayClient()

  let installOutput = ""
  try {
    installOutput = await gw.installSkillFromClawhub(ref)
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    logger.warn(
      `[clawhub-sync] CLI 仓库安装不可用，尝试 HTTP 直连降级: ${slug}: ${reason}`
    )
    const fallback = await installClawhubSkillFromRepoViaHttp(workspaceId, slug, ref)
    if (fallback) return fallback
    return {
      outcome: "failed",
      name: slug,
      error: `仓库安装失败: ${reason}`,
    }
  }

  // 清单 + 目录候选（workspaceDir/managedSkillsDir 由 CLI 清单给出，homedir 兜底）
  let list: Awaited<ReturnType<GatewayClient["listSkills"]>> | null = null
  try {
    list = await gw.listSkills()
  } catch (err) {
    logger.warn(`[clawhub-sync] 仓库安装后读取运行时清单失败（改用磁盘定位）: ${err instanceof Error ? err.message : String(err)}`)
  }

  const dirCandidates: string[] = []
  // 输出中的落盘路径（首次安装与 already exists 提示均含有效路径，以读得到文件为准）
  const outputPaths = [...installOutput.matchAll(/(?:at|to)\s+([^\s"']+skills[/\\][^\s"']+)/gi)]
    .map((m) => m[1].replace(/[.,;]+$/, ""))
  dirCandidates.push(...outputPaths)
  if (list?.workspaceDir) dirCandidates.push(`${list.workspaceDir}/skills/${slug}`)
  if (list?.managedSkillsDir) dirCandidates.push(`${list.managedSkillsDir}/${slug}`)
  dirCandidates.push(`${os.homedir()}/.openclaw/workspace/skills/${slug}`)

  // 依次探测落盘 SKILL.md：CLI 对已存在/失败均可能 exit 0，以读得到文件为准
  let skillMdContent: string | null = null
  let skillDir: string | null = null
  for (const candidate of dirCandidates) {
    const mdPath = candidate.endsWith("SKILL.md") ? candidate : `${candidate}/SKILL.md`
    try {
      const content = await fs.readFile(mdPath, "utf-8")
      if (content.trim()) {
        skillMdContent = content
        skillDir = mdPath.slice(0, mdPath.length - "/SKILL.md".length)
        break
      }
    } catch {
      // 候选不存在 → 下一个
    }
  }

  if (!skillMdContent || !skillDir) {
    const outputHint = installOutput.replace(/\s+/g, " ").trim().slice(0, 200)
    return {
      outcome: "failed",
      name: slug,
      error: `仓库安装未成功落盘（ref: ${ref}）。CLI 输出：${outputHint || "（无输出）"}`,
    }
  }

  // frontmatter 真名（runtime 清单按它收录，可能与仓库 slug 不同）
  const fmName = skillMdContent.match(/^name:\s*(\S+)/m)?.[1]?.trim()
  const fmDescription = skillMdContent.match(/^description:\s*(.+)$/m)?.[1]?.trim()
  const runtimeName = fmName && fmName !== slug ? fmName : slug

  // 清单匹配真名取 meta（emoji/eligible 等）；匹配不到用磁盘信息构造
  let meta: ClawhubSkillMeta | undefined = list?.skills.find((m) => m.name === runtimeName)
  if (!meta) {
    meta = {
      name: runtimeName,
      description: fmDescription ?? `${slug}（自 ClawHub 仓库安装）`,
      eligible: true,
      disabled: false,
      source: "clawhub",
    }
  }
  if (meta.bundled || meta.disabled) {
    return {
      outcome: "blocked",
      name: slug,
      error: meta.bundled ? "内置（bundled）插件不支持单独安装" : "上游已停用该插件",
    }
  }

  // 物化：DB 名统一用仓库 slug（overrides.name），全文直读落盘文件（overrides.skillMdContent）
  // 平台工具适配补丁 + 同目录被引用资源并入（见 applyClawhubPromptPatches / appendReferenceFiles）
  const patchedSkillMdContent = applyClawhubPromptPatches(slug, skillMdContent)
  const fullSkillMdContent = await appendReferenceFiles(patchedSkillMdContent, skillDir)
  const outcome = await upsertClawhubSkill(
    workspaceId,
    gw,
    meta,
    { reviveInactive: true },
    { name: slug, skillMdContent: fullSkillMdContent }
  )
  if (outcome.outcome === "failed") {
    return { outcome: "failed", name: slug, error: outcome.error }
  }
  if (outcome.outcome === "created" || outcome.outcome === "updated") {
    const record = await prisma.skill.findUnique({
      where: { workspaceId_name: { workspaceId, name: slug } },
      select: { id: true },
    })
    return { outcome: outcome.outcome, name: slug, skillId: record?.id }
  }
  return { outcome: "failed", name: slug, error: "安装结果异常" }
}

// ============================================================
// 无 CLI 降级通道：HTTP 直连 clawhub.ai 仓库安装（2026-11-01）
// ============================================================

/** clawhub.ai 公开 API（与 clawhub-market.ts 排名榜/搜索同源，版本锁定 + 超时归一化） */
const CLAWHUB_HTTP_BASE = "https://clawhub.ai/api/v1"
const CLAWHUB_HTTP_TIMEOUT_MS = 15000

/** /api/v1/search 单条结果（仅取安装降级所需字段，顶层与 native.skill 双通道防御） */
interface ClawhubMetaApiItem {
  slug?: string
  displayName?: string
  summary?: string
  ownerHandle?: string | null
  isSuspicious?: boolean
  canonicalUrl?: string | null
  native?: {
    owner?: { handle?: string; displayName?: string | null } | null
    skill?: { slug?: string; summary?: string; isSuspicious?: boolean } | null
  } | null
}

/**
 * 由仓库元数据构建来源可溯的 SKILL.md（技能型注入，与外部插件适配器 buildSkillMd 同构）。
 *
 * 无 CLI 环境拿不到上游 SKILL.md 全文（clawhub.ai 无公开原文端点），注入的是
 * 上游官方摘要 + 行为约定：能力边界如实、不虚构连接、引导用户查上游详情页。
 */
function buildRepoSkillMdFromMeta(params: {
  slug: string
  displayName: string
  summary: string
  ownerHandle: string
}): string {
  const { slug, displayName, summary, ownerHandle } = params
  const detailUrl = `https://clawhub.ai/${ownerHandle}/skills/${slug}`
  return `---
name: ${slug}
description: ${summary || `${slug}（来自 ClawHub 插件仓库）`}
source: clawhub
repo: ${detailUrl}
---

# ${displayName}

${summary || "（上游暂无摘要）"}

## 来源
- ClawHub 仓库: @${ownerHandle}/${slug}（上游已完成第一道安全初审）
- 详情页: ${detailUrl}
- 安装方式：由 ORRIX 插件市场从 ClawHub 仓库注入为技能提示词（skills-only），供智能体在对话/任务中调用。

## 使用约定（对智能体）
本插件当前注入的是上游官方摘要说明，完整 SKILL.md 以详情页为准：
1. 优先按上述摘要描述的能力服务用户请求；
2. 若任务需要具体命令、参数或凭据配置而摘要未覆盖，如实告知用户当前信息有限，
   并引导用户前往上方详情页查看完整说明，或在「连接器」完成对应 MCP 接入；
3. 不得虚构本插件未声明的能力，不得假装已完成任何外部系统连接。
`
}

/**
 * 无 CLI 仓库安装降级：元数据 → 安全审查 → 构建技能说明 → 复用 upsert 物化。
 * 返回 null 表示降级未命中（调用方回退到原始错误），其余为最终安装结果。
 */
async function installClawhubSkillFromRepoViaHttp(
  workspaceId: string,
  slug: string,
  ref: string
): Promise<ClawhubInstallResult | null> {
  const ownerFromRef = ref.replace(/^@/, "").split("/")[0] ?? ""
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), CLAWHUB_HTTP_TIMEOUT_MS)
  let item: ClawhubMetaApiItem | undefined
  try {
    const res = await fetch(
      `${CLAWHUB_HTTP_BASE}/search?q=${encodeURIComponent(slug)}&limit=10`,
      {
        signal: controller.signal,
        headers: { Accept: "application/json", "User-Agent": "orrix-plugin-market" },
        cache: "no-store",
      }
    )
    if (!res.ok) {
      logger.warn(`[clawhub-sync] HTTP 降级搜索失败（HTTP ${res.status}）: ${slug}`)
      return null
    }
    const json = (await res.json()) as { results?: ClawhubMetaApiItem[] }
    const results = Array.isArray(json.results) ? json.results : []
    // 精确 slug 匹配（搜索结果按相关度排序，同名词取第一个精确命中）
    item = results.find((r) => (r.slug ?? r.native?.skill?.slug) === slug)
  } catch (err) {
    logger.warn(
      `[clawhub-sync] HTTP 降级搜索异常: ${slug}: ${err instanceof Error ? err.message : String(err)}`
    )
    return null
  } finally {
    clearTimeout(timer)
  }
  if (!item) {
    logger.warn(`[clawhub-sync] HTTP 降级未在仓库找到插件: ${slug}`)
    return null
  }

  // 上游安全初审（第一道审查由 ClawHub 完成）：可疑 / 不可安装状态拒绝安装
  const suspicious = item.isSuspicious === true || item.native?.skill?.isSuspicious === true
  if (suspicious) {
    return { outcome: "blocked", name: slug, error: "上游安全初审标记为可疑，已禁止安装" }
  }

  const ownerHandle = item.ownerHandle ?? item.native?.owner?.handle ?? ownerFromRef
  const skillMdContent = buildRepoSkillMdFromMeta({
    slug,
    displayName: item.displayName ?? item.native?.skill?.summary?.slice(0, 60) ?? slug,
    summary: item.summary ?? item.native?.skill?.summary ?? "",
    ownerHandle: ownerHandle || "clawhub",
  })

  // 复用统一物化路径：DB 名 = 仓库 slug，全文直供（gateway 仅在缺全文时被调用，
  // 此处必然提供全文，故 CLI 不可用不影响物化）
  const meta = {
    name: slug,
    description: item.summary ?? item.native?.skill?.summary ?? `${slug}（自 ClawHub 仓库安装）`,
    eligible: true,
    disabled: false,
    source: "clawhub",
  }
  const outcome = await upsertClawhubSkill(
    workspaceId,
    createGatewayClient(),
    meta,
    { reviveInactive: true },
    { name: slug, skillMdContent }
  )
  if (outcome.outcome === "failed") {
    return { outcome: "failed", name: slug, error: outcome.error }
  }
  if (outcome.outcome === "created" || outcome.outcome === "updated") {
    logger.info(`[clawhub-sync] HTTP 降级安装成功: ${slug}（${outcome.outcome}）`)
    const record = await prisma.skill.findUnique({
      where: { workspaceId_name: { workspaceId, name: slug } },
      select: { id: true },
    })
    return { outcome: outcome.outcome, name: slug, skillId: record?.id }
  }
  // conflict / skipped：所有权冲突或用户已删除，语义与主通道一致
  return { outcome: outcome.outcome === "skipped" ? "blocked" : "conflict", name: slug }
}

/**
 * 卸载单个 clawhub 技能（软删 status→inactive，不物理删除）。
 *
 * 所有权校验：仅 clawhub 类别记录可经此通道卸载，防止按 name 误删
 * 用户自建（CUSTOM）/平台内置（BUILTIN）同名技能。
 * 卸载后不会被自动恢复（用户删除意图优先）。
 */
export async function uninstallClawhubSkill(
  workspaceId: string,
  name: string
): Promise<ClawhubUninstallResult> {
  if (!SAFE_SKILL_NAME_RE.test(name)) {
    return { outcome: "failed", name, error: `技能名不合法: ${name}` }
  }
  try {
    const existing = await prisma.skill.findUnique({
      where: { workspaceId_name: { workspaceId, name } },
      select: { id: true, category: true, source: true, status: true },
    })
    if (!existing || existing.status === "inactive") {
      return { outcome: "not_installed", name }
    }
    if (!(existing.category ?? "").startsWith(CLAWHUB_CATEGORY_PREFIX)) {
      return { outcome: "conflict", name, error: "非 clawhub 同步技能，无法经此通道卸载" }
    }
    // 被智能体绑定时 deleteSkillRecord 抛错（"正在被 N 个智能体使用…"）→ failed
    await deleteSkillRecord(existing.id)
    return { outcome: "uninstalled", name }
  } catch (err) {
    return {
      outcome: "failed",
      name,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}
