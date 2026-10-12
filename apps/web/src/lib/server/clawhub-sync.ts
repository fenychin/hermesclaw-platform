/**
 * clawhub → Skill 表 同步服务
 *
 * 职责：把 OpenClaw Runtime（clawhub / agents-skills / bundled）已登记的技能
 * 物化为当前工作空间的 Skill 表记录，使两条既有 UI 链路自动共享同一数据源：
 *   - /brain/skills 页面（useSkillStore → /api/brain/skills）
 *   - 对话技能选择器（add-menu-popover → /api/skills/list）
 *   - 对话挂载注入（chat-route-service 按 skillMdContent 注入 SKILL.md 全文）
 *
 * ## 设计要点
 *
 * 1. 幂等 upsert：Skill 表存在 (workspaceId, name) 复合唯一约束，以 name 为
 *    同步主键（与 OpenClaw 执行器按技能名查找的语义一致）。
 * 2. 所有权标记：同步写入的记录 category 固定为 `clawhub:<上游 source>`，
 *    用于 (a) 上游删除后的下线清扫；(b) 避免误改用户自建技能。
 * 3. 不复活软删除：本地已手动删除（status=inactive）的记录不再同步。
 * 4. 不覆盖用户资产：同名记录若为 CUSTOM/BUILTIN 来源且非 clawhub 类别，
 *    跳过并计为 conflict，交由用户在页面上自行处理。
 * 5. 并发默认 2：每个技能的 skills info 都会 spawn CLI 子进程并触碰
 *    SQLite 状态库，高并发会触发状态库写锁竞争（Phase 0 实测）。
 * 6. bundled 技能默认跳过（内置技能体量大且非用户资产，须经「含内置同步」显式
 *    导入，导入后 source=BUILTIN、category=clawhub:bundled，且不参与自动清扫）；
 *    disabled 技能默认跳过（尊重上游停用状态）。
 */
import * as fs from "node:fs/promises"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import {
  createGatewayClient,
  type GatewayClient,
  type ClawhubSkillMeta,
} from "@/lib/server/adapters/openclaw/gateway-client"
import { createSkillRecord, updateSkillRecord, deleteSkillRecord } from "@/lib/server/skills"
import { translateSkillDescription } from "@/lib/server/skill-descriptions-zh"

/** clawhub 同步记录的类别前缀（所有权标记） */
export const CLAWHUB_CATEGORY_PREFIX = "clawhub:"

/**
 * bundled（运行时内置）技能的固定类别：同步导入与清扫保护共用此标记。
 * 不透传上游 source（如 openclaw-bundled），避免内部实现词在 UI 分类中露出。
 */
export const CLAWHUB_BUNDLED_CATEGORY = `${CLAWHUB_CATEGORY_PREFIX}bundled`

/** 与 install 路由一致的技能名安全约束 */
const SAFE_SKILL_NAME_RE = /^[a-zA-Z0-9一-鿿_-]{1,64}$/

export interface ClawhubSyncOptions {
  workspaceId: string
  /** 是否同步 OpenClaw 内置（bundled）技能，默认 false */
  includeBundled?: boolean
  /** 是否同步上游已停用（disabled）技能，默认 false */
  includeDisabled?: boolean
  /** CLI 子进程并发数，默认 2（SQLite 写锁约束） */
  concurrency?: number
  /** 依赖注入入口（测试用） */
  gateway?: GatewayClient
}

export interface ClawhubSyncResult {
  /** 参与同步的上游技能总数（过滤后） */
  total: number
  created: number
  updated: number
  /** 与用户自建/内置技能同名冲突而跳过的数量 */
  conflict: number
  /** 本地已软删除等原因跳过的数量 */
  skipped: number
  /** 上游已删除而被下线（status→inactive）的数量 */
  deactivated: number
  failures: Array<{ name: string; error: string }>
  durationMs: number
}

type UpsertOutcome =
  | { outcome: "created" | "updated" | "conflict" | "skipped"; name: string }
  | { outcome: "failed"; name: string; error: string }

/**
 * 将 OpenClaw Runtime 技能清单同步进指定工作空间的 Skill 表。
 *
 * 语义为声明式全量同步：同步完成后，工作空间内 clawhub 类别记录集合
 * 与上游（按过滤条件）保持一致；上游已消失的记录被软删除下线。
 */
export async function syncClawhubSkillsToWorkspace(
  options: ClawhubSyncOptions
): Promise<ClawhubSyncResult> {
  const startedAt = Date.now()
  const concurrency = options.concurrency ?? 2
  const gateway = options.gateway ?? createGatewayClient()

  const list = await gateway.listSkills()
  const candidates = list.skills.filter((meta) => {
    if (!options.includeBundled && meta.bundled) return false
    if (!options.includeDisabled && meta.disabled) return false
    return Boolean(meta.name)
  })

  const outcomes = await mapWithConcurrency(candidates, concurrency, (meta) =>
    syncOneSkill(options.workspaceId, gateway, meta)
  )

  const result: ClawhubSyncResult = {
    total: candidates.length,
    created: 0,
    updated: 0,
    conflict: 0,
    skipped: 0,
    deactivated: 0,
    failures: [],
    durationMs: 0,
  }
  for (const outcome of outcomes) {
    switch (outcome.outcome) {
      case "created":
        result.created += 1
        break
      case "updated":
        result.updated += 1
        break
      case "conflict":
        result.conflict += 1
        break
      case "skipped":
        result.skipped += 1
        break
      case "failed":
        result.failures.push({ name: outcome.name, error: outcome.error })
        break
    }
  }

  result.deactivated = await deactivateMissingSkills(options.workspaceId, candidates)
  result.durationMs = Date.now() - startedAt

  logger.info(
    `[clawhub-sync] workspace=${options.workspaceId} total=${result.total} ` +
      `created=${result.created} updated=${result.updated} conflict=${result.conflict} ` +
      `skipped=${result.skipped} deactivated=${result.deactivated} failed=${result.failures.length} ` +
      `(${result.durationMs}ms)`
  )
  return result
}

/** upsert 行为选项 */
interface UpsertOptions {
  /**
   * inactive 记录处理：全量同步（默认 false）跳过不复活——用户删除意图优先；
   * 单技能安装（true）视为用户显式安装意图，复活并刷新。
   */
  reviveInactive?: boolean
}

/**
 * 同步单个技能（全量同步入口，保持声明式语义：inactive 不复活）。
 */
async function syncOneSkill(
  workspaceId: string,
  gateway: GatewayClient,
  meta: ClawhubSkillMeta
): Promise<UpsertOutcome> {
  return upsertClawhubSkill(workspaceId, gateway, meta)
}

/**
 * 物化单个技能：skills info 取 SKILL.md 物理路径 → 读全文 → 按
 * (workspaceId, name) 幂等 upsert（全量同步与按需安装共用路径，语义零漂移）。
 *
 * 单技能失败不中断整体同步（failures 数组收集，重跑即重试——upsert 幂等）。
 */
async function upsertClawhubSkill(
  workspaceId: string,
  gateway: GatewayClient,
  meta: ClawhubSkillMeta,
  opts: UpsertOptions = {}
): Promise<UpsertOutcome> {
  const name = meta.name
  try {
    if (!SAFE_SKILL_NAME_RE.test(name)) {
      return { outcome: "failed", name, error: `技能名不合法: ${name}` }
    }

    // skills info → SKILL.md 绝对路径 → 读取全文（对话挂载注入的数据源）。
    // 信息读取失败时仅同步元数据（skillMdContent 为 undefined），不阻断整体。
    let skillMdContent: string | undefined
    try {
      const info = await gateway.showSkill(name)
      if (info.filePath) {
        skillMdContent = await fs.readFile(info.filePath, "utf-8")
      }
    } catch (infoErr) {
      logger.warn(
        `[clawhub-sync] 读取技能源失败（仅同步元数据）: ${name}: ` +
          `${infoErr instanceof Error ? infoErr.message : String(infoErr)}`
      )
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
    }

    const existing = await prisma.skill.findUnique({
      where: { workspaceId_name: { workspaceId, name } },
      select: { id: true, category: true, source: true, status: true },
    })

    if (!existing) {
      await createSkillRecord({ workspaceId, name, ...shared })
      return { outcome: "created", name }
    }

    // 所有权判定：clawhub 类别或 EXTERNAL 来源的记录允许被同步刷新；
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
 * 先经运行时清单核对（上游存在性、bundled/disabled 过滤与全量同步默认
 * 语义一致，且不信任客户端传参），再复用与全量同步完全相同的物化路径
 * upsertClawhubSkill（reviveInactive=true：用户显式安装可复活已卸载记录）。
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
  // 与全量同步默认过滤对齐：内置技能不单独安装；上游已停用不安装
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
 * 卸载单个 clawhub 技能（软删 status→inactive，不物理删除）。
 *
 * 所有权校验：仅 clawhub 类别记录可经此通道卸载，防止按 name 误删
 * 用户自建（CUSTOM）/平台内置（BUILTIN）同名技能。
 * 卸载后全量同步不复活该记录（syncOneSkill 的 skip 语义，用户删除意图优先）。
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

/**
 * 上游删除清扫：clawhub 类别记录中，凡上游清单（过滤后）已不存在的，
 * 软删除下线（status→inactive），不物理删除（保留审计与 SkillBinding 引用）。
 */
async function deactivateMissingSkills(
  workspaceId: string,
  upstream: ClawhubSkillMeta[]
): Promise<number> {
  const upstreamNames = new Set(upstream.map((meta) => meta.name))
  const owned = await prisma.skill.findMany({
    where: { workspaceId, category: { startsWith: CLAWHUB_CATEGORY_PREFIX } },
    select: { id: true, name: true, status: true, category: true },
  })

  let deactivated = 0
  for (const record of owned) {
    // bundled 内置技能不参与自动清扫：其生命周期由「含内置同步」与卸载通道
    // 显式管理，避免「从 Runtime 同步」（默认不含 bundled）把已导入记录误下线
    if ((record.category ?? "") === CLAWHUB_BUNDLED_CATEGORY) continue
    if (record.status !== "inactive" && !upstreamNames.has(record.name)) {
      await updateSkillRecord(record.id, { id: record.id, status: "inactive" })
      deactivated += 1
    }
  }
  return deactivated
}

/** 定并发映射（共享游标；读取-递增为同步操作，无竞态） */
async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let cursor = 0
  const workerCount = Math.max(1, Math.min(limit, items.length))
  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < items.length) {
      const index = cursor
      cursor += 1
      results[index] = await fn(items[index])
    }
  })
  await Promise.all(workers)
  return results
}
