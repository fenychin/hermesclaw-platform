/**
 * Awesome MCP Servers 目录接入（2026-11-05，Workspace ADMIN 指令）
 * —— 优先使用 github.com/punkpeye/awesome-mcp-servers 作为 MCP 上游目录源；
 *    平台自有上游（ORRIX Edge MCP）降为兜底（当前未注册，接入后走既有
 *    MCPRegistryAdapter 同一套注册/巡检/调用链）。
 *
 * 数据源 = 仓库 README.md 原文（多源并行竞速 + 模块级 6h 缓存 + SWR 后台刷新）。
 * 实测格式（2026-11-05）：
 *   - 分类：`### 🔗 <a name="aggregators"></a>Aggregators`（emoji + 锚点 + 名称），
 *     仅取 `## Server Implementations` 之下的段落
 *   - 条目：`- [owner/repo](https://github.com/...) [![glama 徽章](...)](...) 🐍 ☁️ 🍎 🪟 🐧 - 描述`
 *     徽章为 glama.ai 评分；🐍=Python/uvx、📇=TypeScript/Node、☁️=远程托管、🏠=本地
 *   - 可推导安装命令：描述中内嵌 `npx <pkg>` / `uvx <pkg>` / `uv tool install <pkg>`
 *     时自动提取；其余条目为「手动」——安装表单可手动填命令/参数（表单全链复用
 *     POST /api/openclaw/mcp：L2 门禁 + AuditLog + ExecutionEvent）
 */

const CACHE_TTL_MS = 6 * 60 * 60 * 1000
const FETCH_TIMEOUT_MS = 6_000
const MAX_CATEGORIES = 200
const MAX_ENTRIES = 2000

/**
 * 多源抓取链（2026-11-05 生产实测：中国 ECS 直连 raw.githubusercontent.com
 * 被墙/超慢 → 前端「Failed to fetch」）。jsDelivr CDN 国内可达，列为主源：
 *   1. cdn.jsdelivr.net      （jsDelivr 主源）
 *   2. fastly.jsdelivr.net   （Fastly 镜像）
 *   3. raw.githubusercontent.com（官方原始源，海外部署时仍最优）
 * 三源并行竞速（Promise.any），任一成功即返回——冷缓存最坏等待从串行 3×8s
 * 降为单源超时 6s；全部失败抛 AggregateError 走降级缓存。
 * 缓存过期但存在旧数据时走 stale-while-revalidate：立即返回旧目录 +
 * 后台静默刷新，前端打开目录弹窗不再被上游抓取阻塞（2026-11-05 修复「打开慢」）。
 */
const AWESOME_RAW_SOURCES = [
  "https://cdn.jsdelivr.net/gh/punkpeye/awesome-mcp-servers@main/README.md",
  "https://fastly.jsdelivr.net/gh/punkpeye/awesome-mcp-servers@main/README.md",
  "https://raw.githubusercontent.com/punkpeye/awesome-mcp-servers/main/README.md",
]

/** 单条 Awesome 目录条目 */
export interface AwesomeMcpEntry {
  /** 展示名（README 条目名，多为 owner/repo） */
  name: string
  /** 描述（README 原文，多为英文） */
  description: string
  /** 仓库/主页 URL */
  repoUrl: string
  /** Awesome 分类段名（锚点/emoji 剥离后） */
  category: string
  /** 条目标记（🐍 📇 ☁️ 🏠 🍎 🪟 🐧 等，原样保留） */
  markers: string[]
  /** npm 包名（描述内嵌 npx 命令时提取） */
  npmPackage: string | null
  /** PyPI 包名（描述内嵌 uvx / uv tool install 时提取） */
  pypiPackage: string | null
  /** 建议启动命令（可推导时 npx/uvx，否则 null = 手动填） */
  suggestedCommand: string | null
  /** 建议启动参数 */
  suggestedArgs: string[]
  /** 安装模板类型（前端据此启用/置灰「填入表单」） */
  installTemplate: "npm" | "pypi" | "manual"
}

/** 目录聚合结果 */
export interface AwesomeMcpCatalog {
  /** 抓取时间（ISO；缓存命中时为首次抓取时间） */
  fetchedAt: string
  source: string
  /** true = 抓取失败，返回的是上一次成功缓存或空目录 */
  degraded: boolean
  /** 抓取失败原因（degraded 时） */
  error: string | null
  categories: string[]
  entries: AwesomeMcpEntry[]
}

interface CacheSlot {
  at: number
  catalog: AwesomeMcpCatalog
}

// 模块级缓存（Serverless 单实例内存态；过期后走 SWR 后台刷新，不阻塞请求）
let cacheSlot: CacheSlot | null = null
// 后台刷新去重句柄（防止过期窗口内并发请求重复抓取）
let refreshInFlight: Promise<void> | null = null

/** 三源并行竞速抓取 + 解析；全部失败抛 AggregateError */
async function fetchCatalogFromSources(fetchedAt: string): Promise<AwesomeMcpCatalog> {
  const attempts = AWESOME_RAW_SOURCES.map(async (sourceUrl) => {
    const res = await fetch(sourceUrl, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      cache: "no-store",
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const md = await res.text()
    const catalog = parseAwesomeReadme(md, fetchedAt)
    if (catalog.entries.length === 0) {
      throw new Error("README 解析结果为空（上游格式可能变更）")
    }
    return catalog
  })
  return await Promise.any(attempts)
}

/** 抓取并写入缓存；调用方负责异常兜底 */
async function fetchAndCache(fetchedAt: string): Promise<AwesomeMcpCatalog> {
  const catalog = await fetchCatalogFromSources(fetchedAt)
  cacheSlot = { at: Date.now(), catalog }
  return catalog
}

/** 汇总竞速失败的错误信息（AggregateError → 逐源列出） */
function summarizeFetchError(err: unknown): string {
  if (err instanceof AggregateError) {
    const detail = err.errors
      .map((e) => (e instanceof Error ? e.message : String(e)))
      .join("; ")
    return `全部源均不可达（${detail}）`
  }
  return err instanceof Error ? err.message : String(err)
}

/** 抓取 + 解析 Awesome 目录（force = 跳过缓存强制刷新） */
export async function getAwesomeMcpCatalog(force = false): Promise<AwesomeMcpCatalog> {
  const cached = cacheSlot
  if (!force && cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return cached.catalog
  }

  // SWR（stale-while-revalidate）：有过期缓存时立即返回旧目录，后台静默刷新；
  // 前端目录弹窗不再等待上游抓取（修复「Awesome 目录点击响应很慢」）。
  // force（刷新按钮）仍同步等待最新数据。
  if (!force && cached) {
    if (!refreshInFlight) {
      refreshInFlight = fetchAndCache(new Date().toISOString())
        .then(() => undefined)
        .catch((err) => {
          // 后台刷新失败仅告警，不打扰用户（旧数据仍可浏览）
          console.warn("[awesome-mcp] background refresh failed:", summarizeFetchError(err))
        })
        .finally(() => {
          refreshInFlight = null
        })
    }
    return cached.catalog
  }

  const fetchedAt = new Date().toISOString()
  try {
    return await fetchAndCache(fetchedAt)
  } catch (err) {
    const message = summarizeFetchError(err)
    // 降级：优先回退上次成功缓存；无缓存则返回空目录（不抛错，页面可浏览本地注册表）
    if (cacheSlot) {
      return { ...cacheSlot.catalog, degraded: true, error: message }
    }
    return {
      fetchedAt,
      source: AWESOME_RAW_SOURCES[0],
      degraded: true,
      error: message,
      categories: [],
      entries: [],
    }
  }
}

/** 分类行清洗：剥离 emoji 前缀与 <a name> 锚点，保留可读名称 */
function cleanCategoryHeading(heading: string): string | null {
  const stripped = heading
    .replace(/<a name="[^"]*"><\/a>/gi, "")
    .replace(/<[^>]+>/g, "")
    .replace(/[^\p{L}\p{N}&/+'().,\s-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
  return stripped || null
}

/** README 解析：Server Implementations 之下的分类段与条目 */
export function parseAwesomeReadme(md: string, fetchedAt: string): AwesomeMcpCatalog {
  const lines = md.split(/\r?\n/)
  const entries: AwesomeMcpEntry[] = []
  const categories: string[] = []
  const seen = new Set<string>()
  let current = "其他"
  let inServers = false

  // 条目：`- [name](url) [badges] 🐍 ☁️ - description`
  const entryRe = /^-\s+\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)\s*(.*)$/

  for (const rawLine of lines) {
    // 二级标题切换区段：仅 Server Implementations 之下收录
    if (/^##\s+/.test(rawLine)) {
      inServers = /^##\s+Server Implementations/.test(rawLine)
      continue
    }
    if (!inServers) continue

    const heading = rawLine.match(/^###\s+(.+?)\s*$/)
    if (heading) {
      const cat = cleanCategoryHeading(heading[1])
      if (cat && categories.length < MAX_CATEGORIES && !categories.includes(cat)) {
        categories.push(cat)
      }
      if (cat) current = cat
      continue
    }

    const m = rawLine.match(entryRe)
    if (!m) continue
    const [, nameRaw, repoUrl, rest] = m
    const name = nameRaw.trim()
    const dedupeKey = name.toLowerCase()
    if (!name || seen.has(dedupeKey)) continue
    seen.add(dedupeKey)
    if (entries.length >= MAX_ENTRIES) break

    // 剥离 markdown 徽章（[![...](...)](...) 与 ![...](...)）
    const withoutBadges = rest
      .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, " ")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    // 描述 = 第一个 ` - ` 之后的内容；徽章/emoji 区 = 之前
    const dashIdx = withoutBadges.search(/\s-\s/)
    const markerPart = dashIdx >= 0 ? withoutBadges.slice(0, dashIdx) : withoutBadges
    const description =
      dashIdx >= 0
        ? withoutBadges.slice(dashIdx + 3).trim().slice(0, 400)
        : ""
    const markers = Array.from(markerPart.matchAll(/[\p{Extended_Pictographic}]/gu)).map(
      (mm) => mm[0]
    )

    // 安装命令推导：描述内嵌 npx / uvx / uv tool install
    let npmPackage: string | null = null
    let pypiPackage: string | null = null
    let suggestedCommand: string | null = null
    let suggestedArgs: string[] = []
    let installTemplate: AwesomeMcpEntry["installTemplate"] = "manual"

    const npxInDesc = description.match(/`?npx\s+(?:-y\s+)?((?:@[\w.-]+\/)?[\w.-]+)`?/)
    const uvxInDesc = description.match(/`?uvx\s+(?:--from\s+\S+\s+)?([\w.-]+)`?/)
    const uvTool = description.match(/uv\s+tool\s+install\s+([\w.-]+)/)
    if (npxInDesc) {
      npmPackage = npxInDesc[1]
      suggestedCommand = "npx"
      suggestedArgs = ["-y", npmPackage]
      installTemplate = "npm"
    } else if (uvxInDesc) {
      pypiPackage = uvxInDesc[1]
      suggestedCommand = "uvx"
      suggestedArgs = [pypiPackage]
      installTemplate = "pypi"
    } else if (uvTool) {
      pypiPackage = uvTool[1]
      suggestedCommand = "uvx"
      suggestedArgs = [pypiPackage]
      installTemplate = "pypi"
    }

    entries.push({
      name,
      description,
      repoUrl,
      category: current,
      markers,
      npmPackage,
      pypiPackage,
      suggestedCommand,
      suggestedArgs,
      installTemplate,
    })
  }

  return {
    fetchedAt,
    source: AWESOME_RAW_SOURCES[0],
    degraded: false,
    error: null,
    categories,
    entries,
  }
}
