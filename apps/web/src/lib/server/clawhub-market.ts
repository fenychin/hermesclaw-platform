/**
 * Clawhub 技能市场路由服务层（Phase 6 市场化通道）
 *
 * 承载 /api/plugins/clawhub/* 的业务逻辑（API Route 保持薄壳 ≤40 行）：
 *   - list：Runtime listSkills join Skill 表安装状态；Runtime 不可用时降级
 *     DB 已同步清单 + degraded 标记（D4：CLI 冷启动 30-40s 不白屏）
 *   - install：L2 自动化门禁 + 审计 + installClawhubSkill（D6 错误码映射）
 *   - uninstall：审计 + uninstallClawhubSkill（所有权校验 + 被绑定 409）
 */
import { ApiResponse } from "@/lib/server/api-response"
import { createAuditEntry, updateAuditEntry, actorFromSession } from "@/lib/server/audit"
import { checkAutomationGate } from "@/lib/server/guardrail"
import { createGatewayClient } from "@/lib/server/adapters/openclaw/gateway-client"
import type { ClawhubRepoSearchResult } from "@/lib/server/adapters/openclaw/gateway-client"
import {
  CLAWHUB_CATEGORY_PREFIX,
  installClawhubSkill,
  installClawhubSkillFromRepo,
  uninstallClawhubSkill,
} from "@/lib/server/clawhub-sync"
import CLAWHUB_SKILL_META, {
  clawhubCategoryLabel,
  fallbackSkillIcon,
  getDelistedSkill,
  isDelistedSkill,
} from "@/data/clawhub-skill-meta"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import * as fs from "node:fs/promises"

/**
 * ClawHub 技能名安全约束（list / detail / install / uninstall 共用口径）。
 *
 * 2026-11-02 放宽：上游存在 `Self-Improving + Proactive Agent` 这类带空格与 `+`
 * 的合法技能名，旧正则 `[a-zA-Z0-9一-鿿_-]` 会把它们判为非法，导致详情/安装/卸载
 * 三条链路全部 400 —— 市场看得见、装不上的「假插件」。
 *
 * 现口径：首字符必须是字母/数字/CJK（禁止前导 `-`/空格，防路径穿越与命令行参数
 * 注入），后续允许字母/数字/CJK/下划线/连字符/空格/加号，总长 1-64。
 */
const SAFE_SKILL_NAME_RE = /^[a-zA-Z0-9一-鿿][a-zA-Z0-9一-鿿 _+-]{0,63}$/

/**
 * 图标解析（卡片与详情同源，单一真源）：
 *   人工中文文档层 icon 优先 → 未收录技能按名稳定兜底。
 *
 * 刻意不再透传 Runtime frontmatter emoji：上游 emoji 覆盖面不全（26 条里仅 1 条有），
 * 且详情接口不读运行时（读一次要 30-40s 冷启动），混用会导致「卡片一个图标、
 * 弹窗另一个图标」。统一以本函数为唯一出口，保证同一插件在任何入口图标一致。
 */
function resolveSkillIcon(name: string): string {
  return CLAWHUB_SKILL_META[name]?.icon ?? fallbackSkillIcon(name)
}

/**
 * Runtime `missing` 字段归一化为可读中文（2026-11-02）。
 *
 * Runtime 返回的是结构化对象 `{ bins, anyBins, env, config, os }`，
 * 旧实现在前端按 `string | null` 渲染，直接显示成 `[object Object]`。
 * 此处统一转成「缺少可执行程序：python3」这类可直接上屏的文案，供卡片置灰提示使用。
 */
function formatMissingReason(missing: unknown): string | null {
  if (!missing) return null
  if (typeof missing === "string") return missing.trim() || null
  if (typeof missing !== "object") return null
  const m = missing as Record<string, unknown>
  const list = (key: string): string[] =>
    Array.isArray(m[key]) ? (m[key] as unknown[]).map(String).filter(Boolean) : []
  const parts: string[] = []
  const bins = list("bins")
  const anyBins = list("anyBins")
  const env = list("env")
  const config = list("config")
  const os = list("os")
  if (bins.length) parts.push(`缺少可执行程序：${bins.join(", ")}`)
  if (anyBins.length) parts.push(`缺少任一可用程序：${anyBins.join(", ")}`)
  if (env.length) parts.push(`缺少环境变量：${env.join(", ")}`)
  if (config.length) parts.push(`缺少配置：${config.join(", ")}`)
  if (os.length) parts.push(`不支持当前系统：${os.join(", ")}`)
  return parts.length ? parts.join("；") : null
}

/** 市场清单（GET）：Runtime 清单 join DB 安装状态，失败降级 DB 清单 */
/** 用户显式安装判定（2026-11-05 市场口径修正）：仅安装路径（reviveInactive=true）
 *  经 upsertClawhubSkill 写入 `zipPath = "clawhub:install"` 来源标记；clawhub-sync
 *  周期物化行（对话挂载清单用）不带标记——市场 installed 只认标记行，
 *  未安装的目录条目一律显示「安装」按钮，不再默认「已安装」。 */
function isUserInstalled(
  record: { status: string; zipPath: string | null } | null | undefined
): record is { status: string; zipPath: string | null } {
  return Boolean(
    record && record.status === "active" && (record.zipPath ?? "").startsWith("clawhub:")
  )
}

export async function handleClawhubList(workspaceId: string): Promise<Response> {
  const startedAt = Date.now()

  // 仅 status=active 记入「已安装」：软删（inactive）记录的对话注入链路
  // （P2 目录 / P1 挂载 / + 菜单 /api/skills/list）全部只认 active，
  // 若此处不过滤，会把已卸载技能误报为已安装且无法重装（状态死锁）。
  const records = await prisma.skill.findMany({
    where: {
      workspaceId,
      category: { startsWith: CLAWHUB_CATEGORY_PREFIX },
      status: "active",
    },
    select: { id: true, name: true, description: true, status: true, zipPath: true },
  })
  const recordMap = new Map(records.map((r) => [r.name, r]))

  try {
    const list = await createGatewayClient().listSkills()
    // Runtime 清单 + DB active 记录做 union：DB 是「已加入插件」的真源
    // （对话注入只依赖 DB），runtime 清单波动不应让已加入插件从市场中消失。
    const seen = new Set<string>()
    const runtimeMapped = list.skills
      .filter(
        (meta) =>
          !meta.bundled &&
          !meta.disabled &&
          Boolean(meta.name) &&
          // 下架清单（2026-11-02）：功能重叠 / 纯壳技能不再进入货架
          !isDelistedSkill(meta.name)
      )
      .map((meta) => {
        seen.add(meta.name)
        const record = recordMap.get(meta.name)
        // 中文文档层（clawhub-skill-meta）：与精选外部插件同款管理卡片的数据源
        const docMeta = CLAWHUB_SKILL_META[meta.name]
        return {
          name: meta.name,
          nameZh: docMeta?.nameZh ?? null,
          // 中文说明优先级：人工文档 > DB 中文简介（同步时翻译）> Runtime 英文原文
          description:
            docMeta?.descZh ?? record?.description ?? meta.description ?? "",
          emoji: resolveSkillIcon(meta.name),
          category: docMeta?.category ?? "other",
          categoryZh: clawhubCategoryLabel(docMeta?.category),
          usageZh: docMeta?.usageZh ?? [],
          trigger: docMeta?.trigger ?? null,
          requiresZh: docMeta?.requiresZh ?? [],
          eligible: meta.eligible,
          source: meta.source ?? null,
          homepage: meta.homepage ?? null,
          blockedByAllowlist: meta.blockedByAllowlist ?? false,
          missing: formatMissingReason(meta.missing),
          installed: isUserInstalled(record),
          installStatus: record?.status ?? null,
          skillId: record?.id ?? null,
          // 货架归属：openclaw-workspace 是用户本地工作区技能，不属于官方货架，
          // 归入「个人」（origin=repo），避免公开货架被个人技能污染。
          origin: meta.source === "openclaw-workspace" ? "repo" : "catalog",
        }
      })
    // DB-only（runtime 清单缺项）：仅渲染带安装来源标记的记录（用户显式安装）；
    // 无标记的同步物化行属于挂载清单，不是市场条目，不再渲染为「已加入」
    const dbOnlyMapped = records
      .filter((r) => !seen.has(r.name) && (r.zipPath ?? "").startsWith("clawhub:"))
      .map((r) => {
        const docMeta = CLAWHUB_SKILL_META[r.name]
        return {
          name: r.name,
          nameZh: docMeta?.nameZh ?? null,
          description: docMeta?.descZh ?? r.description,
          emoji: resolveSkillIcon(r.name),
          category: docMeta?.category ?? "other",
          categoryZh: clawhubCategoryLabel(docMeta?.category),
          usageZh: docMeta?.usageZh ?? [],
          trigger: docMeta?.trigger ?? null,
          requiresZh: docMeta?.requiresZh ?? [],
          eligible: true,
          source: null,
          homepage: null,
          blockedByAllowlist: false,
          missing: null,
          installed: true,
          installStatus: r.status,
          skillId: r.id,
          origin: "repo",
        }
      })
    // 双视角去重：仓库直装物化后，同一插件可能同时以「DB slug 名（已加入）」和
    // 「runtime frontmatter 名（未物化视角）」出现（如 ppt / ppt-generator）。
    // runtime 条目若与某条已加入记录 description 全等且名字不同 → 判为同一插件，跳过。
    const installedDescriptions = new Set(records.map((r) => r.description ?? ""))
    return ApiResponse.ok({
      skills: [
        ...runtimeMapped.filter(
          (m) => !(m.installed === false && installedDescriptions.has(m.description))
        ),
        ...dbOnlyMapped,
      ],
      degraded: false,
      durationMs: Date.now() - startedAt,
    })
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    logger.warn(`[clawhub-market] Runtime 清单不可用，降级为 DB 清单: ${reason}`)
    const skills = records.map((r) => {
      const docMeta = CLAWHUB_SKILL_META[r.name]
      return {
        name: r.name,
        nameZh: docMeta?.nameZh ?? null,
        description: docMeta?.descZh ?? r.description,
        emoji: resolveSkillIcon(r.name),
        category: docMeta?.category ?? "other",
        categoryZh: clawhubCategoryLabel(docMeta?.category),
        usageZh: docMeta?.usageZh ?? [],
        trigger: docMeta?.trigger ?? null,
        requiresZh: docMeta?.requiresZh ?? [],
        eligible: true,
        source: null,
        homepage: null,
        blockedByAllowlist: false,
        missing: null,
        installed: true,
        installStatus: r.status,
        skillId: r.id,
        origin: "repo",
      }
    })
    return ApiResponse.ok({
      skills,
      degraded: true,
      degradedReason: reason,
      durationMs: Date.now() - startedAt,
    })
  }
}

/** 数字格式化：下载/安装量（1234 → 1.2k） */
function formatCount(n: number | null | undefined): string | null {
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return null
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
  return String(n)
}

/** ClawHub 公开仓库 API 根路径（clawhub.ai 同源数据），版本锁定 + 错误归一化（§12.6 范式） */
const CLAWHUB_REPO_API = "https://clawhub.ai/api/v1"
const CLAWHUB_REPO_TIMEOUT_MS = 15000

/**
 * ClawHub 公开 API 通用 GET（超时 + 错误归一化 + 5xx 单次重试）。
 * 排名榜（/skills）与搜索（/search）共用：Gateway CLI 不可用（如 dev 环境未安装
 * OpenClaw CLI，spawn ENOENT）时的直连降级通道。
 * 上游偶发瞬时 500（实测 200/200/500 波动），单次退避重试消除大部分抖动。
 */
async function fetchClawhubApi<T>(path: string): Promise<T> {
  const attempt = async (): Promise<T> => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), CLAWHUB_REPO_TIMEOUT_MS)
    try {
      const res = await fetch(`${CLAWHUB_REPO_API}${path}`, {
        signal: controller.signal,
        headers: { Accept: "application/json", "User-Agent": "orrix-plugin-market" },
        cache: "no-store",
      })
      if (!res.ok) {
        throw new Error(`ClawHub 仓库响应异常（HTTP ${res.status}）`)
      }
      return (await res.json()) as T
    } finally {
      clearTimeout(timer)
    }
  }
  try {
    return await attempt()
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    // 仅对上游 5xx 重试一次（超时/中止不重试，避免放大延迟）
    if (!/HTTP 5\d\d/.test(msg)) throw err
    await new Promise((r) => setTimeout(r, 800))
    return attempt()
  }
}

/**
 * clawhub.ai /api/v1/search 单条结果（2026-11-01 实测字段）。
 * 顶层字段与 CLI `skills search --json` 返回的 ClawhubRepoSearchResult 几乎同构，
 * 个别字段（installs/categories/isSuspicious）仅在 native.skill.stats 内提供。
 */
interface ClawhubSearchApiItem {
  slug?: string
  displayName?: string
  summary?: string
  icon?: string | null
  downloads?: number | null
  installs?: number | null
  score?: number | null
  featured?: boolean
  official?: boolean
  ownerHandle?: string | null
  owner?: { handle?: string; displayName?: string | null } | null
  categories?: Array<string | { name?: string; slug?: string }> | null
  updatedAt?: number | null
  trust?: ClawhubRepoSearchResult["trust"]
  isSuspicious?: boolean
  canonicalUrl?: string | null
  native?: {
    owner?: { handle?: string; displayName?: string | null; official?: boolean } | null
    skill?: {
      slug?: string
      summary?: string
      categories?: Array<string | { name?: string; slug?: string }> | null
      isSuspicious?: boolean
      stats?: { downloads?: number; installs?: number; stars?: number } | null
    } | null
  } | null
}

/** 搜索 API 结果 → ClawhubRepoSearchResult（防御性映射：字段可能在顶层或 native 内） */
function mapSearchApiItem(item: ClawhubSearchApiItem): ClawhubRepoSearchResult | null {
  const slug = String(item.slug ?? item.native?.skill?.slug ?? "")
  if (!slug) return null
  const rawCategories = item.categories ?? item.native?.skill?.categories ?? null
  return {
    slug,
    summary: item.summary ?? item.native?.skill?.summary ?? "",
    icon: item.icon ?? null,
    score: typeof item.score === "number" ? item.score : undefined,
    downloads: item.downloads ?? item.native?.skill?.stats?.downloads ?? null,
    installs: item.installs ?? item.native?.skill?.stats?.installs ?? null,
    featured: item.featured === true,
    official: item.official === true || item.native?.owner?.official === true,
    categories: rawCategories,
    updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : null,
    owner: {
      handle: item.owner?.handle ?? item.ownerHandle ?? item.native?.owner?.handle ?? undefined,
      displayName:
        item.owner?.displayName ?? item.native?.owner?.displayName ?? undefined,
    },
    trust: item.trust ?? null,
    isSuspicious: item.isSuspicious === true || item.native?.skill?.isSuspicious === true,
    canonicalUrl: item.canonicalUrl ?? null,
  }
}

/**
 * 直连 clawhub.ai 公开搜索 API（Gateway CLI 降级通道）。
 * 与 CLI 搜索同源数据（clawhub.ai），结果保持上游排名序；按 slug 去重。
 */
async function searchClawhubViaHttp(
  q: string,
  limit: number
): Promise<ClawhubRepoSearchResult[]> {
  const json = await fetchClawhubApi<{ results?: ClawhubSearchApiItem[] }>(
    `/search?q=${encodeURIComponent(q)}&limit=${limit}`
  )
  const raw = Array.isArray(json.results) ? json.results : []
  const seen = new Set<string>()
  const mapped: ClawhubRepoSearchResult[] = []
  for (const item of raw) {
    const r = mapSearchApiItem(item)
    if (!r || seen.has(r.slug)) continue
    seen.add(r.slug)
    mapped.push(r)
  }
  return mapped
}

/**
 * ClawHub 外接仓库搜索（GET /api/plugins/clawhub/search?q=）。
 *
 * 结果为仓库排名序（上游 score 排序，透传不重排），join 本地安装状态
 * （slug = 本地技能名）与中文文档层（命中 clawhub-skill-meta 的插件显示中文简介）。
 * 信任信息（official / trust 安全初审 / isSuspicious）原样透传——上游已做第一道
 * 安全审查，本地不再重复审查，仅在 UI 呈现初审结论。
 */
export async function handleClawhubRepoSearch(
  workspaceId: string,
  query: string,
  limit = 20
): Promise<Response> {
  const startedAt = Date.now()
  const q = String(query ?? "").trim()
  if (!q) {
    return ApiResponse.error("缺少搜索关键词", 400)
  }

  // 本地已安装状态（含 inactive，用于把「已卸载可重装」状态带给前端）
  const records = await prisma.skill.findMany({
    where: { workspaceId, category: { startsWith: CLAWHUB_CATEGORY_PREFIX } },
    select: { id: true, name: true, description: true, status: true, zipPath: true },
  })
  const recordMap = new Map(records.map((r) => [r.name, r]))

  let results: ClawhubRepoSearchResult[]
  try {
    const raw = await createGatewayClient().searchClawhubSkills(q, { limit })
    // 搜索路径与排名榜同源防御：上游偶发重复 slug，按首次出现去重保排名序
    const seenSlugs = new Set<string>()
    results = raw.filter((r) => {
      if (!r.slug || seenSlugs.has(r.slug)) return false
      seenSlugs.add(r.slug)
      return true
    })
  } catch (error) {
    // Gateway CLI 不可用（dev 环境未安装 OpenClaw CLI，spawn ENOENT 等）→
    // 降级直连 clawhub.ai 公开搜索 API（与排名榜同源，§12.6 版本锁定 + 错误归一化）
    const reason = error instanceof Error ? error.message : String(error)
    logger.warn(`[clawhub-market] Gateway 搜索不可用，降级直连 clawhub.ai: ${reason}`)
    try {
      results = await searchClawhubViaHttp(q, limit)
    } catch (httpError) {
      const httpReason = httpError instanceof Error ? httpError.message : String(httpError)
      logger.warn(`[clawhub-market] 仓库搜索失败（Gateway + 直连均不可用）: ${httpReason}`)
      return ApiResponse.error(`ClawHub 仓库搜索失败：${httpReason}`, 502)
    }
  }

  const plugins = results.map((r, index) => {
    const record = recordMap.get(r.slug)
    const docMeta = CLAWHUB_SKILL_META[r.slug]
    // 简介中文化优先级：人工中文文档 > 仓库原文（SKILL.md/summary 本身不翻译）
    const categories = Array.isArray(r.categories)
      ? r.categories
          .map((c) => (typeof c === "string" ? c : (c?.name ?? c?.slug ?? "")))
          .filter(Boolean)
      : []
    return {
      slug: r.slug,
      rank: index + 1,
      ref: r.owner?.handle ? `@${r.owner.handle}/${r.slug}` : `@${r.slug}`,
      summary: r.summary ?? "",
      // 中文简介仅在人工文档命中时提供；动态仓库结果如实展示上游原文
      descZh: docMeta?.descZh ?? null,
      nameZh: docMeta?.nameZh ?? null,
      requiresZh: docMeta?.requiresZh ?? [],
      icon: r.icon ?? docMeta?.icon ?? fallbackSkillIcon(r.slug),
      categories,
      downloads: formatCount(r.downloads),
      installs: formatCount(r.installs),
      score: typeof r.score === "number" ? r.score : null,
      featured: r.featured === true,
      official: r.official === true,
      ownerHandle: r.owner?.handle ?? null,
      ownerName: r.owner?.displayName ?? r.owner?.handle ?? null,
      updatedAt: typeof r.updatedAt === "number" ? new Date(r.updatedAt).toISOString() : null,
      trust: r.trust ?? null,
      isSuspicious: r.isSuspicious === true,
      installability: r.trust?.installability ?? null,
      canonicalUrl: r.canonicalUrl ?? null,
      installed: isUserInstalled(record),
      skillId: isUserInstalled(record) ? record.id : null,
      uninstallable: isUserInstalled(record),
    }
  })

  return ApiResponse.ok({
    plugins,
    query: q,
    durationMs: Date.now() - startedAt,
  })
}

/** clawhub.ai /api/v1/skills 排名榜单条结果 */
interface ClawhubRepoApiItem {
  ownerHandle?: string
  slug?: string
  displayName?: string
  summary?: string
  topics?: string[] | null
  stats?: { downloads?: number; installs?: number; stars?: number; versions?: number } | null
  updatedAt?: number | null
  latestVersion?: { version?: string; license?: string } | null
}

/**
 * ClawHub 外接仓库默认排名榜（GET /api/plugins/clawhub/repo）。
 *
 * 数据源 = clawhub.ai 公开仓库 API（与 clawhub.ai/plugins 市场页同源），
 * 按 sort（downloads/installs/stars/updatedAt）排名返回——即用户打开页面
 * 无需搜索即可看到的「仓库排名列表」。join 本地安装状态与中文文档层。
 */
export async function handleClawhubRepoList(
  workspaceId: string,
  sort = "downloads",
  limit = 20
): Promise<Response> {
  const startedAt = Date.now()
  const sortKey = ["downloads", "installs", "stars", "updatedAt"].includes(sort)
    ? sort
    : "downloads"

  const records = await prisma.skill.findMany({
    where: { workspaceId, category: { startsWith: CLAWHUB_CATEGORY_PREFIX } },
    select: { id: true, name: true, status: true, zipPath: true },
  })
  const recordMap = new Map(records.map((r) => [r.name, r]))

  let items: ClawhubRepoApiItem[]
  try {
    const json = await fetchClawhubApi<{ items?: ClawhubRepoApiItem[] }>(
      `/skills?sort=${encodeURIComponent(sortKey)}&limit=${limit}`
    )
    const raw = Array.isArray(json.items) ? json.items : []
    // 上游偶发返回重复 slug（前端以 slug 作为 React key 与安装入参），按首次出现去重保排名序
    const seenSlugs = new Set<string>()
    items = raw.filter((item) => {
      const slug = String(item.slug ?? "")
      if (!slug || seenSlugs.has(slug)) return false
      seenSlugs.add(slug)
      return true
    })
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    logger.warn(`[clawhub-market] ClawHub 仓库列表获取失败: ${reason}`)
    return ApiResponse.error(`ClawHub 仓库暂不可达：${reason}`, 502)
  }

  const plugins = items.map((item, index) => {
    const slug = String(item.slug ?? "")
    const record = recordMap.get(slug)
    const docMeta = CLAWHUB_SKILL_META[slug]
    return {
      slug,
      rank: index + 1,
      ref: item.ownerHandle ? `@${item.ownerHandle}/${slug}` : `@${slug}`,
      name: item.displayName ?? slug,
      summary: item.summary ?? "",
      descZh: docMeta?.descZh ?? null,
      nameZh: docMeta?.nameZh ?? null,
      requiresZh: docMeta?.requiresZh ?? [],
      icon: docMeta?.icon ?? fallbackSkillIcon(slug),
      categories: Array.isArray(item.topics) ? item.topics.filter(Boolean) : [],
      downloads: formatCount(item.stats?.downloads),
      installs: formatCount(item.stats?.installs),
      stars: formatCount(item.stats?.stars),
      score: null,
      featured: false,
      official: false,
      ownerHandle: item.ownerHandle ?? null,
      ownerName: item.ownerHandle ?? null,
      updatedAt:
        typeof item.updatedAt === "number" ? new Date(item.updatedAt).toISOString() : null,
      trust: null,
      isSuspicious: false,
      installability: null,
      canonicalUrl: item.ownerHandle ? `/${item.ownerHandle}/skills/${slug}` : null,
      installed: isUserInstalled(record),
      skillId: isUserInstalled(record) ? record.id : null,
      uninstallable: isUserInstalled(record),
    }
  })

  return ApiResponse.ok({
    plugins,
    sort: sortKey,
    source: "clawhub.ai",
    durationMs: Date.now() - startedAt,
  })
}

/**
 * 单技能详情（GET /api/plugins/clawhub/[name]）：中文文档 + 安装状态 + SKILL.md 原文。
 * 已安装读 DB（skillMdContent 真源）；未安装 best-effort 读 Runtime 技能文件，失败不阻断。
 */
export async function getClawhubSkillDetail(
  workspaceId: string,
  name: string
): Promise<Response> {
  if (!SAFE_SKILL_NAME_RE.test(name)) {
    return ApiResponse.error("技能名不合法", 400)
  }
  const record = await prisma.skill.findFirst({
    where: {
      workspaceId,
      name,
      category: { startsWith: CLAWHUB_CATEGORY_PREFIX },
    },
    select: {
      id: true,
      status: true,
      description: true,
      skillMdContent: true,
      zipPath: true,
    },
  })

  // 下架技能：未安装 → 410（Gone）并给出替代项；已安装存量记录仍可查看/卸载
  if (!record || record.status !== "active") {
    const delisted = getDelistedSkill(name)
    if (delisted) {
      const successorName = delisted.successor
        ? CLAWHUB_SKILL_META[delisted.successor]?.nameZh ?? delisted.successor
        : null
      return ApiResponse.error(
        `该插件已下架：${delisted.reason}` +
          (successorName ? ` 请改用「${successorName}」。` : ""),
        410
      )
    }
  }

  let skillMdContent: string | null = record?.skillMdContent ?? null
  if (!skillMdContent) {
    try {
      const info = await createGatewayClient().showSkill(name)
      if (info.filePath) skillMdContent = await fs.readFile(info.filePath, "utf-8")
    } catch (err) {
      logger.warn(
        `[clawhub-market] 详情读取技能源失败（返回无原文）: ${name}: ` +
          `${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  const docMeta = CLAWHUB_SKILL_META[name]
  return ApiResponse.ok({
    skill: {
      name,
      nameZh: docMeta?.nameZh ?? null,
      description: docMeta?.descZh ?? record?.description ?? "",
      usageZh: docMeta?.usageZh ?? [],
      trigger: docMeta?.trigger ?? null,
      requiresZh: docMeta?.requiresZh ?? [],
      // 图标：与卡片同源的唯一解析（不再出现默认 🧩，也不会卡片/弹窗不一致）
      emoji: resolveSkillIcon(name),
      category: docMeta?.category ?? "other",
      categoryZh: clawhubCategoryLabel(docMeta?.category),
      installed: isUserInstalled(record),
      skillId: isUserInstalled(record) ? record.id : null,
      skillMdContent,
    },
  })
}

/** 按需安装（POST）：L2 门禁 + 审计 + 安装，失败按语义映射状态码（D6） */
export async function handleClawhubInstall(
  workspaceId: string,
  name: string,
  confirm: boolean,
  fromRepo: { ref: string } | null = null
): Promise<Response> {
  const actor = await actorFromSession()

  // 下架技能：直接 410，避免用户绕过前端置灰强行安装（2026-11-02 精简决策）
  const delisted = getDelistedSkill(name)
  if (delisted) {
    const successorName = delisted.successor
      ? CLAWHUB_SKILL_META[delisted.successor]?.nameZh ?? delisted.successor
      : null
    return ApiResponse.error(
      `该插件已下架：${delisted.reason}` +
        (successorName ? ` 请改用「${successorName}」。` : ""),
      410
    )
  }

  const gate = await checkAutomationGate({
    automationLevel: "L2",
    riskLevel: "medium",
    confirmed: confirm,
    actionName: `安装 ClawHub 插件: ${name}${fromRepo ? `（仓库直装 ${fromRepo.ref}）` : ""}`,
  })
  if (!gate.ok) return gate.response

  const auditEntry = await createAuditEntry({
    actor,
    action: "plugin.clawhub.install",
    targetType: "skill",
    targetId: name,
    detail: fromRepo
      ? `从 ClawHub 仓库安装插件: ${name}（${fromRepo.ref}，上游已完成安全初审）`
      : `按需安装 clawhub 插件: ${name}`,
    riskLevel: "medium",
    workspaceId,
    automationLevel: "L2",
    triggeredBy: "user",
  })

  try {
    const result = fromRepo
      ? await installClawhubSkillFromRepo(workspaceId, name, fromRepo.ref)
      : await installClawhubSkill(workspaceId, name)

    if (result.outcome === "created" || result.outcome === "updated") {
      await updateAuditEntry({
        auditId: auditEntry.auditId,
        status: "success",
        detail: `ClawHub 插件安装成功（${result.outcome === "created" ? "新增" : "刷新"}）: ${name}`,
      })
      return ApiResponse.ok({
        outcome: result.outcome,
        name,
        skillId: result.skillId ?? null,
      })
    }

    await updateAuditEntry({
      auditId: auditEntry.auditId,
      status: "failed",
      detail: result.error ?? `安装结果: ${result.outcome}`,
    })
    const status =
      result.outcome === "not_found"
        ? 404
        : result.outcome === "conflict" || result.outcome === "blocked"
          ? 409
          : /timeout|超时/i.test(result.error ?? "")
            ? 504
            : 500
    return ApiResponse.error(result.error ?? `安装失败: ${name}`, status)
  } catch (error) {
    return ApiResponse.error(
      error instanceof Error ? error.message : `安装 clawhub 技能失败: ${name}`,
      500
    )
  }
}

/** 卸载（DELETE）：审计 + 卸载；被绑定 409（deleteSkillRecord 软删守卫） */
export async function handleClawhubUninstall(
  workspaceId: string,
  name: string
): Promise<Response> {
  const actor = await actorFromSession()

  const auditEntry = await createAuditEntry({
    actor,
    action: "plugin.clawhub.uninstall",
    targetType: "skill",
    targetId: name,
    detail: `卸载 ClawHub 插件: ${name}`,
    riskLevel: "low",
    workspaceId,
    automationLevel: "L2",
    triggeredBy: "user",
  })

  try {
    const result = await uninstallClawhubSkill(workspaceId, name)

    if (result.outcome === "uninstalled") {
      await updateAuditEntry({
        auditId: auditEntry.auditId,
        status: "success",
        detail: `ClawHub 插件已卸载（软下线）: ${name}`,
      })
      return ApiResponse.ok({ outcome: result.outcome, name })
    }

    await updateAuditEntry({
      auditId: auditEntry.auditId,
      status: "failed",
      detail: result.error ?? `卸载结果: ${result.outcome}`,
    })
    const status =
      result.outcome === "not_installed" ? 404 : result.outcome === "conflict" ? 409 : 500
    return ApiResponse.error(result.error ?? `卸载失败: ${name}`, status)
  } catch (error) {
    const msg = error instanceof Error ? error.message : "卸载 ClawHub 插件失败"
    // 技能被智能体引用 → 409 冲突（deleteSkillRecord 守卫）
    const status = /正在被|解除绑定/.test(msg) ? 409 : 500
    return ApiResponse.error(msg, status)
  }
}
