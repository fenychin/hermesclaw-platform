/**
 * 本地 dev 市场（Local Dev Marketplace）—— ORRIX 插件开发闭环的服务层
 *
 * 复刻 ZCode plugin-creator 能力（开发、校验插件，完成本地 dev 市场安装、试用与更新），
 * 适配 ORRIX 插件契约：插件安装真源与外部插件同口径 —— Skill(source=EXTERNAL,
 * category=external:dev-<id>)，安装即可被能力目录/load_skill/+ 菜单发现与挂载。
 *
 * 目录契约（dev 市场源 = <repo>/plugins-dev/<pluginId>/）：
 *   plugin.json  — 插件清单 { id, name, description, version, category, icon, author, capabilities }
 *   SKILL.md     — 技能正文（frontmatter name 须等于清单 id，version 与清单一致）
 *
 * 与既有链路的关系：
 *   - 精选外部插件（external-plugins.json）与 ClawHub 安装均为「远端市场」；
 *     dev 市场是「本地仓库内市场」，面向插件开发者迭代，互不干扰。
 *   - 安装/更新复用 createSkillRecord / updateSkillRecord（保留绑定，幂等复活），
 *     卸载复用 deleteSkillRecord 软删守卫。
 *
 * 三域归属：Hermes 平台域（插件开发工具）
 */
import * as fs from "fs"
import * as path from "path"
import { prisma } from "@/lib/prisma"
import { validateSkillMd, parseFrontmatter } from "@orrix/agent-os/sdk"
import { createSkillRecord, updateSkillRecord, deleteSkillRecord } from "@/lib/server/skills"

// ============================================================
// 目录解析
// ============================================================

/** dev 市场根目录候选：运行态 cwd（apps/web）、仓库根（cwd 上跳一/两级）依次探测 */
function marketplaceDirCandidates(): string[] {
  const cwd = process.cwd()
  return [
    path.join(cwd, "plugins-dev"),
    path.resolve(cwd, "..", "plugins-dev"),
    path.resolve(cwd, "..", "..", "plugins-dev"),
  ]
}

/** 解析 dev 市场根目录（不创建）；不存在时返回 null */
export function resolveDevMarketplaceDir(): string | null {
  for (const dir of marketplaceDirCandidates()) {
    if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) return dir
  }
  return null
}

/** 解析 dev 市场根目录（scaffold 用，确保存在） */
function ensureDevMarketplaceDir(): string {
  const existing = resolveDevMarketplaceDir()
  if (existing) return existing
  const dir = marketplaceDirCandidates()[0]!
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

// ============================================================
// 清单契约
// ============================================================

export interface DevPluginManifest {
  /** 插件 id：小写字母/数字/连字符，2-48 位（安装后 category = external:dev-<id>） */
  id: string
  name: string
  description: string
  /** semver 风格版本（dev 市场版本对比依据） */
  version: string
  /** 展示分类（如 实用工具 / 办公提效 / 工具） */
  category: string
  /** emoji 图标 */
  icon: string
  author: string
  capabilities: string[]
}

const DEV_PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]{1,47}$/
const SEMVER_RE = /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/

function parseManifest(rawDir: string, dirName: string): { manifest: DevPluginManifest } | { error: string } {
  const manifestPath = path.join(rawDir, "plugin.json")
  if (!fs.existsSync(manifestPath)) return { error: "缺少 plugin.json 清单" }
  let json: unknown
  try {
    json = JSON.parse(fs.readFileSync(manifestPath, "utf-8"))
  } catch (err) {
    return { error: `plugin.json 解析失败: ${err instanceof Error ? err.message : String(err)}` }
  }
  const m = json as Partial<DevPluginManifest>
  if (!m.id || !DEV_PLUGIN_ID_RE.test(m.id)) {
    return { error: `清单 id 不合法（需小写字母/数字/连字符，2-48 位）: ${m.id ?? "(空)"}` }
  }
  if (m.id !== dirName) return { error: `清单 id (${m.id}) 与目录名 (${dirName}) 不一致` }
  if (!m.name || typeof m.name !== "string") return { error: "缺少 name" }
  if (!m.description || typeof m.description !== "string") return { error: "缺少 description" }
  if (!m.version || !SEMVER_RE.test(m.version)) {
    return { error: `version 须为 semver 风格（如 0.1.0）: ${m.version ?? "(空)"}` }
  }
  if (!Array.isArray(m.capabilities) || m.capabilities.length === 0) {
    return { error: "capabilities 不能为空" }
  }
  return {
    manifest: {
      id: m.id,
      name: m.name,
      description: m.description,
      version: m.version,
      category: typeof m.category === "string" && m.category.trim() ? m.category : "实用工具",
      icon: typeof m.icon === "string" && m.icon.trim() ? m.icon : "🧩",
      author: typeof m.author === "string" && m.author.trim() ? m.author : "local",
      capabilities: m.capabilities.map(String),
    },
  }
}

// ============================================================
// 命名口径（与 external-plugin-adapter 的 ext- 前缀并行，dev 市场用 dev- 前缀）
// ============================================================

export function devSkillNameFor(pluginId: string): string {
  return `dev-${pluginId}`
}

export function devSkillCategoryFor(pluginId: string): string {
  return `external:dev-${pluginId}`
}

// ============================================================
// 列表（含已安装状态与版本对比）
// ============================================================

export interface DevMarketplaceEntry {
  manifest: DevPluginManifest
  /** SKILL.md 校验是否通过（不通过时 install 会被拒） */
  skillMdValid: boolean
  skillMdErrors: string[]
  installed: boolean
  installedVersion: string | null
  /** 磁盘版本 > 已装版本 → 可更新 */
  upgradable: boolean
  skillId: string | null
}

function compareSemver(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => parseInt(x, 10) || 0)
  const pb = b.split(/[.-]/).map((x) => parseInt(x, 10) || 0)
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0)
  }
  return 0
}

/** 校验单个插件的 SKILL.md（frontmatter name/version 与清单一致性） */
function validateSkillMdFor(manifest: DevPluginManifest, rawDir: string): { valid: boolean; errors: string[] } {
  const mdPath = path.join(rawDir, "SKILL.md")
  if (!fs.existsSync(mdPath)) return { valid: false, errors: ["缺少 SKILL.md"] }
  const content = fs.readFileSync(mdPath, "utf-8")
  const validation = validateSkillMd(content)
  if (!validation.valid) return { valid: false, errors: validation.errors }
  const fm = parseFrontmatter(content)
  const errors: string[] = []
  if (fm?.name && fm.name !== manifest.id) {
    errors.push(`SKILL.md frontmatter name (${fm.name}) 应与清单 id (${manifest.id}) 一致`)
  }
  if (fm?.version && fm.version !== manifest.version) {
    errors.push(`SKILL.md frontmatter version (${fm.version}) 与清单 version (${manifest.version}) 不一致`)
  }
  return { valid: errors.length === 0, errors }
}

/** 列出 dev 市场全部插件（含安装状态/版本对比），市场目录缺失时返回空 */
export async function listDevMarketplace(workspaceId: string): Promise<DevMarketplaceEntry[]> {
  const root = resolveDevMarketplaceDir()
  if (!root) return []
  const entries = fs.readdirSync(root, { withFileTypes: true })
  const result: DevMarketplaceEntry[] = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const dir = path.join(root, entry.name)
    const parsed = parseManifest(dir, entry.name)
    if ("error" in parsed) continue // 清单损坏的目录跳过（validate 接口可查看详情）
    const skillMd = validateSkillMdFor(parsed.manifest, dir)
    const skill = await prisma.skill.findFirst({
      where: { workspaceId, category: devSkillCategoryFor(parsed.manifest.id) },
      select: { id: true, version: true, status: true },
    })
    const installed = Boolean(skill && skill.status === "active")
    const installedVersion = skill?.version ?? null
    result.push({
      manifest: parsed.manifest,
      skillMdValid: skillMd.valid,
      skillMdErrors: skillMd.errors,
      installed,
      installedVersion,
      upgradable: installed && installedVersion !== null && compareSemver(parsed.manifest.version, installedVersion) > 0,
      skillId: skill?.id ?? null,
    })
  }
  return result.sort((a, b) => a.manifest.id.localeCompare(b.manifest.id))
}

// ============================================================
// 校验（完整报告，含清单损坏目录）
// ============================================================

export interface DevPluginValidationReport {
  id: string
  valid: boolean
  errors: string[]
  warnings: string[]
}

export function validateDevPlugin(pluginId: string): DevPluginValidationReport {
  const root = resolveDevMarketplaceDir()
  const base: DevPluginValidationReport = { id: pluginId, valid: false, errors: [], warnings: [] }
  if (!root) {
    base.errors.push("dev 市场目录不存在（plugins-dev/）")
    return base
  }
  const dir = path.join(root, pluginId)
  if (!DEV_PLUGIN_ID_RE.test(pluginId) || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    base.errors.push(`插件目录不存在: plugins-dev/${pluginId}`)
    return base
  }
  const parsed = parseManifest(dir, pluginId)
  if ("error" in parsed) {
    base.errors.push(parsed.error)
    return base
  }
  const skillMd = validateSkillMdFor(parsed.manifest, dir)
  base.errors.push(...skillMd.errors)
  base.valid = base.errors.length === 0
  return base
}

// ============================================================
// 安装 / 更新（幂等：同 category Skill 存在则更新复活）
// ============================================================

export interface DevPluginInstallResult {
  installed: boolean
  updated: boolean
  skillId: string
  version: string
}

export async function installDevPlugin(pluginId: string, workspaceId: string): Promise<DevPluginInstallResult> {
  const root = resolveDevMarketplaceDir()
  if (!root) throw new Error("dev 市场目录不存在（plugins-dev/）")
  if (!DEV_PLUGIN_ID_RE.test(pluginId)) throw new Error(`插件 id 不合法: ${pluginId}`)
  const dir = path.join(root, pluginId)
  if (!fs.existsSync(dir)) throw new Error(`插件目录不存在: plugins-dev/${pluginId}`)

  const parsed = parseManifest(dir, pluginId)
  if ("error" in parsed) throw new Error(parsed.error)
  const manifest = parsed.manifest

  const skillMd = validateSkillMdFor(manifest, dir)
  if (!skillMd.valid) {
    throw new Error(`SKILL.md 校验失败: ${skillMd.errors.join("; ")}`)
  }
  const skillMdContent = fs.readFileSync(path.join(dir, "SKILL.md"), "utf-8")

  const category = devSkillCategoryFor(manifest.id)
  const existing = await prisma.skill.findFirst({
    where: { workspaceId, category },
    select: { id: true },
  })

  if (existing) {
    await updateSkillRecord(existing.id, {
      id: existing.id,
      description: manifest.description,
      version: manifest.version,
      source: "EXTERNAL",
      skillMdContent,
      status: "active",
    })
    return { installed: true, updated: true, skillId: existing.id, version: manifest.version }
  }

  const skill = await createSkillRecord({
    workspaceId,
    name: devSkillNameFor(manifest.id),
    description: manifest.description,
    version: manifest.version,
    category,
    source: "EXTERNAL",
    skillMdContent,
    automationLevel: "L2",
  })
  return { installed: true, updated: false, skillId: skill.id, version: manifest.version }
}

/** 卸载 dev 市场插件（软删，绑定守卫与产品既有口径一致） */
export async function uninstallDevPlugin(pluginId: string, workspaceId: string): Promise<{ uninstalled: boolean; skillId: string }> {
  if (!DEV_PLUGIN_ID_RE.test(pluginId)) throw new Error(`插件 id 不合法: ${pluginId}`)
  const skill = await prisma.skill.findFirst({
    where: { workspaceId, category: devSkillCategoryFor(pluginId), status: "active" },
    select: { id: true },
  })
  if (!skill) throw new Error(`dev 插件未安装: ${pluginId}`)
  await deleteSkillRecord(skill.id)
  return { uninstalled: true, skillId: skill.id }
}

// ============================================================
// 详情（插件市场「已验证」详情页数据源；虚拟 id 约定 dev:<pluginId>，
// 与 clawhub 分支的 clawhub:<name> 同款前缀惯例）
// ============================================================

export interface DevPluginDetail {
  /** 虚拟 id：dev:<pluginId>（外部插件列表/详情页统一用此形态） */
  id: string
  pluginId: string
  manifest: DevPluginManifest
  installed: boolean
  skillId: string | null
  installedVersion: string | null
  upgradable: boolean
  /** 仓库内源码目录（相对仓库根），如 plugins-dev/plugin-creator */
  sourceDir: string
}

export async function getDevPluginDetail(workspaceId: string, pluginId: string): Promise<DevPluginDetail | null> {
  if (!DEV_PLUGIN_ID_RE.test(pluginId)) return null
  const root = resolveDevMarketplaceDir()
  if (!root) return null
  const dir = path.join(root, pluginId)
  if (!fs.existsSync(dir)) return null
  const parsed = parseManifest(dir, pluginId)
  if ("error" in parsed) return null
  const skill = await prisma.skill.findFirst({
    where: { workspaceId, category: devSkillCategoryFor(pluginId) },
    select: { id: true, version: true, status: true },
  })
  const installed = Boolean(skill && skill.status === "active")
  const installedVersion = skill?.version ?? null
  return {
    id: `dev:${pluginId}`,
    pluginId,
    manifest: parsed.manifest,
    installed,
    skillId: skill?.id ?? null,
    installedVersion,
    upgradable: installed && installedVersion !== null && compareSemver(parsed.manifest.version, installedVersion) > 0,
    sourceDir: `plugins-dev/${pluginId}`,
  }
}

// ============================================================
// 脚手架（插件创建器核心：生成 plugin.json + SKILL.md 模板）
// ============================================================

export interface DevPluginScaffoldInput {
  id: string
  name: string
  description: string
  category?: string
  icon?: string
  author?: string
  capabilities?: string[]
}

export interface DevPluginScaffoldResult {
  pluginId: string
  dir: string
  files: string[]
}

const SCAFFOLD_SKILL_MD_TEMPLATE = (m: DevPluginManifest): string => `---
name: ${m.id}
description: ${m.description}
version: ${m.version}
---

# ${m.name}

${m.description}

## 能力清单 (can_do)

${m.capabilities.map((c) => `- ${c}`).join("\n")}

## 使用方式

安装后在本工作空间对话中描述需求即可唤起；也可在输入框「+」菜单勾选挂载完整说明。

## 约束条件 (cannot_do)

- 仅在本插件声明的能力范围内响应，超范围内容明确说明。
- 资料未覆盖的数字、日期、价格等事实标注「待确认」，禁止编造。

## 更新指引

修改 plugins-dev/${m.id}/plugin.json 的 version（如 0.1.0 → 0.2.0）与 SKILL.md 同步后，
在「插件市场 → 本地 dev 市场」点击「更新」即可升级到新版本。
`

export function scaffoldDevPlugin(input: DevPluginScaffoldInput): DevPluginScaffoldResult {
  if (!DEV_PLUGIN_ID_RE.test(input.id)) {
    throw new Error(`插件 id 不合法（需小写字母/数字/连字符，2-48 位）: ${input.id}`)
  }
  if (!input.name?.trim()) throw new Error("缺少 name")
  if (!input.description?.trim()) throw new Error("缺少 description")

  const root = ensureDevMarketplaceDir()
  const dir = path.join(root, input.id)
  if (fs.existsSync(dir)) {
    throw new Error(`插件目录已存在: plugins-dev/${input.id}（如需重建请先手动移除）`)
  }
  fs.mkdirSync(dir, { recursive: true })

  const manifest: DevPluginManifest = {
    id: input.id,
    name: input.name.trim(),
    description: input.description.trim(),
    version: "0.1.0",
    category: input.category?.trim() || "实用工具",
    icon: input.icon?.trim() || "🧩",
    author: input.author?.trim() || "local",
    capabilities: (input.capabilities?.map((c) => c.trim()).filter(Boolean) ?? []).length
      ? input.capabilities!.map((c) => c.trim()).filter(Boolean)
      : ["（在 plugin.json 的 capabilities 中描述本插件能力）"],
  }

  const files: string[] = []
  const manifestPath = path.join(dir, "plugin.json")
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf-8")
  files.push("plugin.json")
  const mdPath = path.join(dir, "SKILL.md")
  fs.writeFileSync(mdPath, SCAFFOLD_SKILL_MD_TEMPLATE(manifest), "utf-8")
  files.push("SKILL.md")

  return { pluginId: manifest.id, dir, files }
}
