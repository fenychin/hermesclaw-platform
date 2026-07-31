/**
 * Search URL Builder —— 把 SearchTarget 翻译为可访问 URL（P2 #10）
 *
 * 识别规则：
 * 1. target.query 本身就是合法 http(s) URL → 直接返回（如 https://acme.example.com）
 * 2. target.allowedDomains[0] 存在 + query 非空 → 拼成 https://<domain>/<query>
 *    （query 会被追加为 path 或 q 参数；按 domain 是否已带 path 区分）
 * 3. 以上都不满足 → 视为搜索词，构造 https://www.bing.com/search?q=...
 *    （默认用 Bing 而非 Google，适配阿里云国内节点无代理场景）
 *
 * 三域边界：OpenClaw 内部 utility。
 * 不引入额外依赖（用原生 URL 解析做合法性校验）。
 */
import type { SearchTarget } from "@hermesclaw/event-contracts"

/** 默认搜索引擎；用 Bing 适配国内节点（无需代理也能直连） */
const DEFAULT_SEARCH_ENGINE = "https://www.bing.com/search"

/** 允许的 URL scheme（白名单防注入） */
const ALLOWED_PROTOCOLS = new Set(["http:", "https:"])

export interface BuildSearchUrlInput {
  target: SearchTarget
  /** 兜底搜索引擎 URL（含 ? 占位）；默认 Google */
  defaultSearchEngine?: string
}

export function buildSearchUrl(input: BuildSearchUrlInput): string {
  const { target, defaultSearchEngine = DEFAULT_SEARCH_ENGINE } = input
  const raw = (target.query ?? "").trim()

  // 规则 1：query 本身就是 URL
  if (isHttpUrl(raw)) return raw

  // 规则 2：query 非空 + 显式 allowedDomains[0] → 拼到 domain 后
  if (raw && target.allowedDomains && target.allowedDomains.length > 0) {
    const domain = normalizeDomain(target.allowedDomains[0])
    if (domain) {
      // 兜底：query 当作 path 段 + search 参数
      const encodedQuery = encodeURIComponent(raw)
      // 如果 domain 已带 path（罕见但合法），直接拼 q 参数；否则 path = raw
      return `https://${domain}/search?q=${encodedQuery}`
    }
  }

  // 规则 3：兜底 → Google 搜索
  const encoded = encodeURIComponent(raw)
  const sep = defaultSearchEngine.includes("?") ? "&" : "?"
  return `${defaultSearchEngine}${sep}q=${encoded}`
}

/**
 * 识别 raw 字符串是否是可访问的 http(s) URL。
 * - 必须能被 URL 解析
 * - 协议必须在白名单内
 * - 必须含 host
 */
export function isHttpUrl(raw: string): boolean {
  if (!raw) return false
  try {
    const u = new URL(raw)
    return ALLOWED_PROTOCOLS.has(u.protocol) && Boolean(u.hostname)
  } catch {
    return false
  }
}

/**
 * 规范化 domain：去除协议、尾部斜杠、空格。
 *   "https://acme.com/"  →  "acme.com"
 *   "  acme.com  "       →  "acme.com"
 *   "javascript:alert(1)" →  "" （被协议白名单拒）
 *   "evil.com:80"        →  "" （裸域名不允许带端口/冒号，防止 javascript:/file:/data: 绕过）
 */
function normalizeDomain(input: string): string {
  const trimmed = input.trim()
  if (!trimmed) return ""
  // 已经带协议
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed)
      return ALLOWED_PROTOCOLS.has(u.protocol) ? u.hostname : ""
    } catch {
      return ""
    }
  }
  // 裸域名：拒绝带冒号（javascript:alert(1) / file:/... / data:... 等）
  if (trimmed.includes(":")) return ""
  // 去除尾部斜杠
  return trimmed.replace(/\/+$/, "")
}