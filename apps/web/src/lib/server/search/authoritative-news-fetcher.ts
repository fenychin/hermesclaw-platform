/**
 * 权威媒体 RSS 聚合器（2026-08-30 · 深研信息源扩展）
 *
 * 目的：弥补深研「信息源基本都是国内」的缺口——用 Google News RSS 按研究实体聚合
 * Reuters / Bloomberg / AP / FT / BBC 等国际权威媒体的即时新闻，供深研报告引用。
 *
 * 实现：
 * - Google News RSS（news.google.com/rss/search?q=<entity>）按实体聚合国际权威媒体，
 *   标准 RSS 2.0 XML（<item> 含 title/link/description/pubDate），与 parseBingRss 兼容。
 * - 用 fetchWithCurl 抓取（Google News RSS 是公开 feed，无反爬；中国大陆可访问）。
 * - 复用 multi-search-engine.ts 的 parseBingRss（已验证的最稳 RSS 解析器）。
 *
 * 治理：
 * - 出站抓取走 fetchWithCurl（内部过 SSRF 网关）。
 * - Google News RSS 是公开 feed，不含敏感外发，无 G2/G5 额外门控（与 multiSearch 本地
 *   免费 RSS 引擎同一级别；仍建议调用方遵循 resolveExternalSearchPolicy）。
 */

import { fetchWithCurl } from "@/lib/server/connectors/github-connector"
import { parseBingRss, type SearchResult } from "./multi-search-engine"

/** 可信权威媒体域名（用于结果过滤标注；Google News RSS 已按实体聚合，此处仅作为增强提示候选） */
const AUTHORITY_DOMAINS = [
  "reuters.com",
  "bloomberg.com",
  "apnews.com",
  "ft.com",
  "bbc.com",
  "wsj.com",
  "economist.com",
  "theguardian.com",
  "nbcnews.com",
  "cbsnews.com",
] as const

/** 单个权威源的指标名（当前用实体查询，multi-source 留作未来扩展） */
const NEWS_MAX_RESULTS = 12
const RSS_FETCH_TIMEOUT_MS = 10_000

/**
 * 按研究实体抓取国际权威媒体聚合 RSS（Google News RSS）。
 *
 * @param entity 研究实体名（公司/品牌/行业关键词，如 "CATL"、"动力电池"）
 * @param maxResults 返回结果上限（默认 12）
 * @returns SearchResult[]（engine 标 "权威媒体RSS"）
 *
 * 注：query 为实体名，不含 site: 前缀——Google News RSS 支持按实体全文搜索，
 * 返回结果天然覆盖 Reuters/Bloomberg/AP 等权威媒体，且带 pubDate（即时）。
 */
export async function fetchAuthoritativeNews(
  entity: string,
  maxResults = NEWS_MAX_RESULTS,
): Promise<SearchResult[]> {
  const clean = entity.trim()
  if (!clean) return []

  const rssUrl =
    `https://news.google.com/rss/search?q=${encodeURIComponent(clean)}&hl=en-US&gl=US&ceid=US:en`

  let xml: string
  try {
    xml = await Promise.race([
      fetchWithCurl(rssUrl),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("权威媒体 RSS 抓取超时")), RSS_FETCH_TIMEOUT_MS),
      ),
    ])
  } catch (err) {
    // 抓取失败静默降级（不阻断深研主流程）
    return []
  }

  const items = parseBingRss(xml)
  return items
    .filter((it) => it.title && it.link)
    .slice(0, maxResults)
    .map((it) => ({
      ...it,
      engine: "权威媒体RSS",
      // 若是权威域名再加标记，便于上层证据分级
      snippet: it.snippet,
    }))
}

/** 是否权威媒体域名（供上层证据分级/去重用） */
export function isAuthorityDomain(url: string): boolean {
  try {
    const host = new URL(url).hostname
    return AUTHORITY_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`))
  } catch {
    return false
  }
}
