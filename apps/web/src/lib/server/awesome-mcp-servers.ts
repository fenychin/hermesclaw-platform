/**
 * Awesome MCP Servers 目录接入（2026-11-05，Workspace ADMIN 指令）
 * —— 优先使用 github.com/punkpeye/awesome-mcp-servers 作为 MCP 上游目录源；
 *    平台自有上游（ORRIX Edge MCP）降为兜底（当前未注册，接入后走既有
 *    MCPRegistryAdapter 同一套注册/巡检/调用链）。
 *
 * 数据源 = 仓库 README.md 原文（raw.githubusercontent.com，模块级 6h 缓存）：
 *   - `### / #### <分类>` 标题 → 分类段
 *   - `- **[名称](仓库URL)**: 描述` 条目
 *   - npm 徽章 `img.shields.io/npm/v/<pkg>` → 建议命令 `npx -y <pkg>`
 *   - PyPI 徽章 `img.shields.io/pypi/v/<pkg>` → 建议命令 `uvx <pkg>`
 *
 * 设计边界：本模块只做「目录浏览 + 安装命令建议」；安装仍走既有
 * POST /api/openclaw/mcp 全链（L2 门禁 + AuditLog + ExecutionEvent），
 * 安装后由 OpenClaw Gateway 统一托管（stdIO 拉起、对话工具调用、健康巡检）。
 */

const AWESOME_RAW_URL =
  "https://raw.githubusercontent.com/punkpeye/awesome-mcp-servers/main/README.md"

const CACHE_TTL_MS = 6 * 60 * 60 * 1000
const FETCH_TIMEOUT_MS = 15_000
const MAX_CATEGORIES = 120
const MAX_ENTRIES = 1500

/** 单条 Awesome 目录条目 */
export interface AwesomeMcpEntry {
  /** 展示名（README 条目名） */
  name: string
  /** 描述（README 原文，多为英文） */
  description: string
  /** 仓库/主页 URL */
  repoUrl: string
  /** Awesome 分类段名（原文，多为英文） */
  category: string
  /** npm 包名（徽章解析命中时） */
  npmPackage: string | null
  /** PyPI 包名（徽章解析命中时） */
  pypiPackage: string | null
  /** 建议启动命令（npm → npx，pypi → uvx，其余 null = 需手动填） */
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

/** README 解析：分类段 + 条目 + 安装徽章 */
export function parseAwesomeReadme(md: string, fetchedAt: string): AwesomeMcpCatalog {
  const lines = md.split(/\r?\n/)
  const entries: AwesomeMcpEntry[] = []
  const categories: string[] = []
  const seen = new Set<string>()
  let current = "其他"

  // 条目：`- **[名称](URL)**: 描述...`（兼容 `- **[名称](URL)** — 描述` 与无粗体变体）
  const entryRe = /^[-*]\s*\*\*\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)\*\*\s*[:：—-]\s*(.+)$/

  for (const rawLine of lines) {
    const heading = rawLine.match(/^#{3,4}\s+(.+?)\s*$/)
    if (heading && !/^links|^contributing|^license|^star history/i.test(heading[1])) {
      const cat = heading[1].replace(/^\p{Emoji}+\s*/u, "").replace(/^[🖱️💡🖥🎙📡🧠🗄🔍⚙📜🤖💬📚🌊🎵📅📱🛠🔒📰🚀💻🏢📝🔌🧬🔖🎯📦⚡🗃🌐🔐🕸🧰🔬✉️📊🏦🧾🧑‍💻🪄🧲🗂🦾🧨🧵🗄️]+$/gu, "").trim()
      if (cat && categories.length < MAX_CATEGORIES && !categories.includes(cat)) {
        categories.push(cat)
      }
      if (cat) current = cat
      continue
    }

    const m = rawLine.match(entryRe)
    if (!m) continue
    const [, nameRaw, repoUrl, descRaw] = m
    const name = nameRaw.trim()
    const dedupeKey = name.toLowerCase()
    if (!name || seen.has(dedupeKey)) continue
    seen.add(dedupeKey)
    if (entries.length >= MAX_ENTRIES) continue

    const description = descRaw
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "") // 去内联徽章图
      .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, "") // 去链接徽章
      .replace(/\s*-\s*$/,"")
      .trim()
      .slice(0, 400)

    const npmMatch = rawLine.match(/img\.shields\.io\/npm\/v(?:d)?\/((?:@[\w.-]+\/)?[\w.-]+?)\.(?:svg|png|json|gif)/i)
    const pypiMatch = rawLine.match(/img\.shields\.io\/pypi\/v\/([\w.-]+?)\.(?:svg|png|json|gif)/i)
    const npmPackage = npmMatch ? npmMatch[1] : null
    const pypiPackage = pypiMatch ? pypiMatch[1] : null

    let suggestedCommand: string | null = null
    let suggestedArgs: string[] = []
    let installTemplate: AwesomeMcpEntry["installTemplate"] = "manual"
    if (npmPackage) {
      suggestedCommand = "npx"
      suggestedArgs = ["-y", npmPackage]
      installTemplate = "npm"
    } else if (pypiPackage) {
      suggestedCommand = "uvx"
      suggestedArgs = [pypiPackage]
      installTemplate = "pypi"
    }

    entries.push({
      name,
      description,
      repoUrl,
      category: current,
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
