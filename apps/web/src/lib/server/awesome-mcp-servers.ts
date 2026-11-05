/**
 * Awesome MCP Servers 目录接入（2026-11-05，Workspace ADMIN 指令）
 * —— 优先使用 github.com/punkpeye/awesome-mcp-servers 作为 MCP 上游目录源；
 *    平台自有上游（ORRIX Edge MCP）降为兜底（当前未注册，接入后走既有
 *    MCPRegistryAdapter 同一套注册/巡检/调用链）。
 *
 * 数据源 = 仓库 README.md 原文（raw.githubusercontent.com，模块级 6h 缓存）。
 * 实测格式（2026-11-05）：
 *   - 分类：`### 🔗 <a name="aggregators"></a>Aggregators`（emoji + 锚点 + 名称），
 *     仅取 `## Server Implementations` 之下的段落
 *   - 条目：`- [owner/repo](https://github.com/...) [![glama 徽章](...)](...) 🐍 ☁️ 🍎 🪟 🐧 - 描述`
 *     徽章为 glama.ai 评分；🐍=Python/uvx、📇=TypeScript/Node、☁️=远程托管、🏠=本地
 *   - 可推导安装命令：描述中内嵌 `npx <pkg>` / `uvx <pkg>` / `uv tool install <pkg>`
 *     时自动提取；其余条目为「手动」——安装表单可手动填命令/参数（表单全链复用
 *     POST /api/openclaw/mcp：L2 门禁 + AuditLog + ExecutionEvent）
 */

const AWESOME_RAW_URL =
  "https://raw.githubusercontent.com/punkpeye/awesome-mcp-servers/main/README.md"

const CACHE_TTL_MS = 6 * 60 * 60 * 1000
const FETCH_TIMEOUT_MS = 15_000
const MAX_CATEGORIES = 200
const MAX_ENTRIES = 2000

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

// 模块级缓存（Serverless 单实例内存态；过期后下次调用重新抓取）
let cacheSlot: CacheSlot | null = null

/** 抓取 + 解析 Awesome 目录（force = 跳过缓存强制刷新） */
export async function getAwesomeMcpCatalog(force = false): Promise<AwesomeMcpCatalog> {
  if (!force && cacheSlot && Date.now() - cacheSlot.at < CACHE_TTL_MS) {
    return cacheSlot.catalog
  }

  const fetchedAt = new Date().toISOString()
  try {
    const res = await fetch(AWESOME_RAW_URL, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      cache: "no-store",
    })
    if (!res.ok) throw new Error(`README 拉取失败: HTTP ${res.status}`)
    const md = await res.text()
    const catalog = parseAwesomeReadme(md, fetchedAt)
    if (catalog.entries.length === 0) {
      throw new Error("README 解析结果为空（上游格式可能变更）")
    }
    cacheSlot = { at: Date.now(), catalog }
    return catalog
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    // 降级：优先回退上次成功缓存；无缓存则返回空目录（不抛错，页面可浏览本地注册表）
    if (cacheSlot) {
      return { ...cacheSlot.catalog, degraded: true, error: message }
    }
    return {
      fetchedAt,
      source: AWESOME_RAW_URL,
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
    source: AWESOME_RAW_URL,
    degraded: false,
    error: null,
    categories,
    entries,
  }
}
