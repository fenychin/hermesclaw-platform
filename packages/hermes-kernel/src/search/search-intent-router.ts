/**
 * Search Intent Router — 搜索意图路由
 *
 * 三域原则第一域：Hermes Control Kernel。
 * 将自然语言/结构化输入映射为去行业化的搜索意图类型，
 * 不做任何执行层决策，只输出 SearchIntent。
 */

import type { SearchFrontendPrimary } from "@hermesclaw/event-contracts"

export type SearchIntentType =
  | "direct_url_fetch"
  | "company_discovery"
  | "official_website_validation"
  | "social_footprint_search"
  | "industry_research"

export interface SearchIntent {
  type: SearchIntentType
  /** 前端一级 mode（SEARCH-P2-#100）。
   *  体现"用多大力度搜"，与 type（搜什么业务实体）正交。 */
  frontendPrimary: SearchFrontendPrimary
  /** 原始查询 */
  query: string
  /** 提取的实体（公司名、人名、URL 等） */
  entities: SearchEntity[]
  /** 目标域名白名单（若用户显式指定） */
  allowedDomains?: string[]
  /** 目标域名黑名单 */
  blockedDomains?: string[]
  /** 期望结果数量 */
  maxResults?: number
  /** 搜索深度 */
  depth?: "quick" | "standard" | "deep"
  /** 置信度 0-1 */
  confidence: number
}

export interface SearchEntity {
  kind: "url" | "company" | "person" | "product" | "keyword"
  value: string
}

export interface RouteSearchInput {
  rawText: string
  /** 可选的结构化提示，如前端选择的搜索模式 */
  mode?: SearchIntentType
  /** 前端一级 mode（SEARCH-P2-#100）。缺省视为 "search"。 */
  frontendPrimary?: SearchFrontendPrimary
  /** 行业上下文（仅用于意图判断，不进入执行层） */
  industryHint?: string
}

export interface SearchIntentRouter {
  route(input: RouteSearchInput): SearchIntent
}

export interface SearchIntentRouterDeps {
  /** 可选的 LLM 调用；不提供时使用规则路由 */
  callLlm?(system: string, user: string): Promise<string>
}

const URL_REGEX = /^https?:\/\/[^\s]+/i
const DOMAIN_REGEX = /(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9][a-z0-9-]{0,61}[a-z0-9]/i

const COMPANY_KEYWORDS = [
  "公司", "企业", "官网", "corporation", "company", "inc", "ltd", "co.", "gmbh",
]
const SOCIAL_KEYWORDS = [
  "社媒", "社交媒体", "linkedin", "twitter", "facebook", "instagram", "微博", "脉脉",
  "社交", "social media", "footprint",
]
const INDUSTRY_KEYWORDS = [
  "行业", "市场", "趋势", "报告", "industry", "market", "trend", "report",
]
const OFFICIAL_SITE_KEYWORDS = [
  "官网验证", "网站验证", "official website", "validate website", "网站是否有效",
]

export function createSearchIntentRouter(_deps: SearchIntentRouterDeps = {}): SearchIntentRouter {
  return {
    route(input) {
      const text = input.rawText.trim()
      const lower = text.toLowerCase()
      // SEARCH-P2-#100：frontendPrimary 缺省视为 "search"，确保既有调用方兼容
      const frontendPrimary: SearchFrontendPrimary = input.frontendPrimary ?? "search"

      // 1. 若显式指定 mode，优先使用
      if (input.mode) {
        return buildIntent(input.mode, text, lower, frontendPrimary)
      }

      // 2. URL 直抓：输入本身就是 URL
      if (URL_REGEX.test(text)) {
        return buildIntent("direct_url_fetch", text, lower, frontendPrimary, [extractUrlEntity(text)])
      }

      // 3. 官网验证
      if (OFFICIAL_SITE_KEYWORDS.some((k) => lower.includes(k.toLowerCase()))) {
        return buildIntent("official_website_validation", text, lower, frontendPrimary)
      }

      // 4. 社媒足迹
      if (SOCIAL_KEYWORDS.some((k) => lower.includes(k.toLowerCase()))) {
        return buildIntent("social_footprint_search", text, lower, frontendPrimary)
      }

      // 5. 行业研究
      if (INDUSTRY_KEYWORDS.some((k) => lower.includes(k.toLowerCase()))) {
        return buildIntent("industry_research", text, lower, frontendPrimary)
      }

      // 6. 公司发现
      if (COMPANY_KEYWORDS.some((k) => lower.includes(k.toLowerCase()))) {
        return buildIntent("company_discovery", text, lower, frontendPrimary)
      }

      // 7. 兜底：直接 URL 抓取或公司发现
      const domainMatches = text.match(DOMAIN_REGEX)
      if (domainMatches) {
        return buildIntent(
          "direct_url_fetch",
          text,
          lower,
          frontendPrimary,
          domainMatches.map((d) => ({ kind: "url" as const, value: d })),
        )
      }

      return buildIntent("company_discovery", text, lower, frontendPrimary)
    },
  }
}

function buildIntent(
  type: SearchIntentType,
  query: string,
  lower: string,
  frontendPrimary: SearchFrontendPrimary,
  extraEntities?: SearchEntity[],
): SearchIntent {
  const entities: SearchEntity[] = extraEntities ?? []

  // 简单实体提取：URL、域名
  const urlMatches = query.match(URL_REGEX)
  if (urlMatches) {
    for (const url of urlMatches) {
      if (!entities.some((e) => e.value === url)) {
        entities.push(extractUrlEntity(url))
      }
    }
  }

  // 公司名提取（引号内或首字母大写连续词）
  const quoted = query.match(/[""]([^""]+)[""]/g)
  if (quoted) {
    for (const q of quoted) {
      const value = q.replace(/[""]/g, "").trim()
      if (value) {
        entities.push({ kind: "company", value })
      }
    }
  }

  // company_discovery 兜底：从文本中提取首字母大写连续词作为公司名候选
  if (type === "company_discovery" && !entities.some((e) => e.kind === "company")) {
    const candidate = query.match(/\b[A-Z][a-zA-Z]+(?:\s+[A-Z][a-zA-Z]+)*\b/)
    if (candidate) {
      entities.push({ kind: "company", value: candidate[0] })
    }
  }

  return {
    type,
    frontendPrimary,
    query,
    entities,
    maxResults: inferMaxResults(lower),
    depth: inferDepth(lower),
    confidence: 0.8,
  }
}

function extractUrlEntity(url: string): SearchEntity {
  return { kind: "url", value: url }
}

function inferMaxResults(lower: string): number | undefined {
  if (lower.includes("deep")) return 20
  if (lower.includes("standard")) return 10
  if (lower.includes("quick")) return 5
  return undefined
}

function inferDepth(lower: string): "quick" | "standard" | "deep" | undefined {
  if (lower.includes("deep")) return "deep"
  if (lower.includes("quick")) return "quick"
  if (lower.includes("standard")) return "standard"
  return undefined
}
