/**
 * Search Cache — 搜索缓存与去重（SEARCH-V3-#C6）
 *
 * 三域归属：OpenClaw Execution Runtime（执行层缓存）
 *
 * 功能：
 * 1. URL 抓取缓存：canonical URL + access mode 为 key，缓存正文摘要 + contentHash + 质量指标
 * 2. 搜索查询缓存：规范化 query + provider + 时间范围 + domain filters 为 key
 * 3. 缓存命中时仍生成 receipt（标记 cacheHit=true），不重复网络请求
 * 4. 不缓存认证私密内容到共享 workspace 范围
 * 5. TTL 按内容类型配置：新闻较短、文档较长
 * 6. 去重：canonical URL / contentHash / 高相似度 snippet
 *
 * 不侵入 Hermes 控制逻辑，仅在 OpenClaw 执行层提供缓存能力。
 */

import { createHash } from "node:crypto"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import type { Prisma } from "@/generated/prisma-v3/client"

// ─── 类型 ─────────────────────────────────────────────────────────────

export interface CacheEntry {
  /** 缓存键 */
  cacheKey: string
  /** 缓存类型 */
  cacheType: "url_fetch" | "search_query"
  /** 原始 URL 或规范化查询 */
  sourceUrl: string
  /** 访问模式 */
  accessMode: string
  /** 正文摘要 */
  excerpt: string
  /** 内容指纹 */
  contentHash: string
  /** 页面标题 */
  title: string | null
  /** 内容质量 */
  qualityJson: Record<string, unknown>
  /** 原始证据引用 */
  evidenceRef: string | null
  /** ETag */
  etag: string | null
  /** Last-Modified */
  lastModified: string | null
  /** 抓取时间 */
  fetchedAt: Date
  /** 过期时间 */
  expiresAt: Date
}

export interface UrlFetchCacheInput {
  workspaceId: string
  url: string
  accessMode: string
  excerpt: string
  contentHash: string
  title?: string
  qualityJson?: Record<string, unknown>
  evidenceRef?: string
  etag?: string
  lastModified?: string
  /** 内容类型（决定 TTL） */
  contentType?: "news" | "doc" | "social" | "default"
  /** 自定义 TTL（毫秒，优先于 contentType） */
  ttlMs?: number
}

export interface SearchQueryCacheInput {
  workspaceId: string
  query: string
  provider: string
  timeRangeDays?: number
  domainFilters?: string[]
  results: string
  resultCount: number
  /** 自定义 TTL（毫秒） */
  ttlMs?: number
}

export interface CacheLookupResult {
  hit: boolean
  entry?: CacheEntry
  /** 是否已过期（hit=true 但 expiresAt < now） */
  expired: boolean
}

// ─── 常量 ─────────────────────────────────────────────────────────────

/** TTL 配置（毫秒） */
const TTL_BY_CONTENT_TYPE: Record<string, number> = {
  news: 30 * 60 * 1000,       // 30 分钟
  doc: 24 * 60 * 60 * 1000,   // 24 小时
  social: 15 * 60 * 1000,     // 15 分钟
  default: 6 * 60 * 60 * 1000, // 6 小时
}

/** 摘要最大字符数（缓存存储限制） */
const MAX_EXCERPT_CHARS = 5000

// ─── 缓存键生成 ───────────────────────────────────────────────────────

/**
 * 生成 URL 抓取缓存的 cacheKey。
 * key = SHA-256(workspaceId + canonicalUrl + accessMode)
 */
export function generateUrlCacheKey(workspaceId: string, url: string, accessMode: string): string {
  const canonical = canonicalizeUrl(url)
  const raw = `${workspaceId}|${canonical}|${accessMode}`
  return createHash("sha256").update(raw).digest("hex").substring(0, 32)
}

/**
 * 生成搜索查询缓存的 cacheKey。
 * key = SHA-256(workspaceId + normalizedQuery + provider + timeRange + domainFilters)
 */
export function generateSearchCacheKey(
  workspaceId: string,
  query: string,
  provider: string,
  timeRangeDays?: number,
  domainFilters?: string[],
): string {
  const normalized = normalizeQuery(query)
  const domains = (domainFilters ?? []).sort().join(",")
  const raw = `${workspaceId}|${normalized}|${provider}|${timeRangeDays ?? 0}|${domains}`
  return createHash("sha256").update(raw).digest("hex").substring(0, 32)
}

// ─── URL 规范化 ───────────────────────────────────────────────────────

/**
 * 规范化 URL：去除 fragment、排序 query 参数、小写 host、去除 trailing slash。
 * 用于缓存键生成和去重。
 */
export function canonicalizeUrl(url: string): string {
  try {
    const u = new URL(url)
    // 小写 host
    u.hostname = u.hostname.toLowerCase()
    // 去除 fragment
    u.hash = ""
    // 排序 query 参数
    const params = new URLSearchParams(u.searchParams)
    const sorted = new URLSearchParams()
    for (const key of [...params.keys()].sort()) {
      const values = params.getAll(key).sort()
      for (const v of values) {
        sorted.append(key, v)
      }
    }
    u.search = sorted.toString()
    // 去除 trailing slash（但保留根路径 /）
    let result = u.toString()
    if (result.endsWith("/") && u.pathname !== "/") {
      result = result.slice(0, -1)
    }
    return result
  } catch {
    return url
  }
}

/**
 * 规范化搜索查询：trim、压缩空白、小写。
 */
function normalizeQuery(query: string): string {
  return query.trim().replace(/\s+/g, " ").toLowerCase()
}

// ─── 缓存读写 ─────────────────────────────────────────────────────────

/**
 * 查询 URL 抓取缓存。
 */
export async function lookupUrlFetchCache(
  workspaceId: string,
  url: string,
  accessMode: string,
  forceRefresh = false,
): Promise<CacheLookupResult> {
  if (forceRefresh) {
    return { hit: false, expired: false }
  }

  const cacheKey = generateUrlCacheKey(workspaceId, url, accessMode)
  try {
    const entry = await prisma.searchCacheEntry.findUnique({
      where: { cacheKey },
    })
    if (!entry) {
      return { hit: false, expired: false }
    }
    const now = new Date()
    const expired = entry.expiresAt < now
    if (expired) {
      // 过期缓存不返回（但可考虑 stale-while-revalidate，此处简化为 miss）
      return { hit: false, expired: true }
    }
    return {
      hit: true,
      expired: false,
      entry: dbEntryToCacheEntry(entry),
    }
  } catch (err) {
    logger.warn("[SearchCache] URL 缓存查询失败", {
      cacheKey,
      error: err instanceof Error ? err.message : String(err),
    })
    return { hit: false, expired: false }
  }
}

/**
 * 写入 URL 抓取缓存。
 */
export async function writeUrlFetchCache(input: UrlFetchCacheInput): Promise<void> {
  const cacheKey = generateUrlCacheKey(input.workspaceId, input.url, input.accessMode)
  const ttlMs = input.ttlMs ?? TTL_BY_CONTENT_TYPE[input.contentType ?? "default"] ?? TTL_BY_CONTENT_TYPE.default
  const expiresAt = new Date(Date.now() + ttlMs)
  const excerpt = input.excerpt.length > MAX_EXCERPT_CHARS
    ? input.excerpt.slice(0, MAX_EXCERPT_CHARS)
    : input.excerpt

  try {
    await prisma.searchCacheEntry.upsert({
      where: { cacheKey },
      create: {
        workspaceId: input.workspaceId,
        cacheKey,
        cacheType: "url_fetch",
        sourceUrl: input.url,
        accessMode: input.accessMode,
        excerpt,
        contentHash: input.contentHash,
        title: input.title ?? null,
        qualityJson: (input.qualityJson ?? {}) as Prisma.InputJsonValue,
        evidenceRef: input.evidenceRef ?? null,
        etag: input.etag ?? null,
        lastModified: input.lastModified ?? null,
        fetchedAt: new Date(),
        expiresAt,
      },
      update: {
        excerpt,
        contentHash: input.contentHash,
        title: input.title ?? null,
        qualityJson: (input.qualityJson ?? {}) as Prisma.InputJsonValue,
        evidenceRef: input.evidenceRef ?? null,
        etag: input.etag ?? null,
        lastModified: input.lastModified ?? null,
        fetchedAt: new Date(),
        expiresAt,
      },
    })
  } catch (err) {
    logger.warn("[SearchCache] URL 缓存写入失败", {
      cacheKey,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

/**
 * 查询搜索查询缓存。
 */
export async function lookupSearchQueryCache(
  workspaceId: string,
  query: string,
  provider: string,
  timeRangeDays?: number,
  domainFilters?: string[],
  forceRefresh = false,
): Promise<CacheLookupResult> {
  if (forceRefresh) {
    return { hit: false, expired: false }
  }

  const cacheKey = generateSearchCacheKey(workspaceId, query, provider, timeRangeDays, domainFilters)
  try {
    const entry = await prisma.searchCacheEntry.findUnique({
      where: { cacheKey },
    })
    if (!entry) {
      return { hit: false, expired: false }
    }
    const now = new Date()
    const expired = entry.expiresAt < now
    if (expired) {
      return { hit: false, expired: true }
    }
    return {
      hit: true,
      expired: false,
      entry: dbEntryToCacheEntry(entry),
    }
  } catch (err) {
    logger.warn("[SearchCache] 搜索查询缓存查询失败", {
      cacheKey,
      error: err instanceof Error ? err.message : String(err),
    })
    return { hit: false, expired: false }
  }
}

/**
 * 写入搜索查询缓存。
 */
export async function writeSearchQueryCache(input: SearchQueryCacheInput): Promise<void> {
  const cacheKey = generateSearchCacheKey(
    input.workspaceId,
    input.query,
    input.provider,
    input.timeRangeDays,
    input.domainFilters,
  )
  const ttlMs = input.ttlMs ?? TTL_BY_CONTENT_TYPE.default
  const expiresAt = new Date(Date.now() + ttlMs)
  const contentHash = hashContent(input.results)
  const excerpt = input.results.length > MAX_EXCERPT_CHARS
    ? input.results.slice(0, MAX_EXCERPT_CHARS)
    : input.results

  try {
    await prisma.searchCacheEntry.upsert({
      where: { cacheKey },
      create: {
        workspaceId: input.workspaceId,
        cacheKey,
        cacheType: "search_query",
        sourceUrl: input.query,
        accessMode: "indexed-snippet",
        excerpt,
        contentHash,
        title: null,
        qualityJson: { resultCount: input.resultCount } as Prisma.InputJsonValue,
        evidenceRef: null,
        etag: null,
        lastModified: null,
        fetchedAt: new Date(),
        expiresAt,
      },
      update: {
        excerpt,
        contentHash,
        qualityJson: { resultCount: input.resultCount } as Prisma.InputJsonValue,
        fetchedAt: new Date(),
        expiresAt,
      },
    })
  } catch (err) {
    logger.warn("[SearchCache] 搜索查询缓存写入失败", {
      cacheKey,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

// ─── 去重工具 ─────────────────────────────────────────────────────────

/**
 * 对搜索结果按 canonical URL 去重。
 * 保留首次出现的条目，后续重复 URL 被过滤。
 */
export function dedupByUrl<T extends { url: string }>(items: T[]): T[] {
  const seen = new Set<string>()
  const result: T[] = []
  for (const item of items) {
    const canonical = canonicalizeUrl(item.url)
    if (seen.has(canonical)) continue
    seen.add(canonical)
    result.push(item)
  }
  return result
}

/**
 * 对搜索结果按 contentHash 去重。
 * 相同 contentHash 的条目只保留第一个。
 */
export function dedupByContentHash<T extends { contentHash?: string }>(items: T[]): T[] {
  const seen = new Set<string>()
  const result: T[] = []
  for (const item of items) {
    if (!item.contentHash) {
      result.push(item)
      continue
    }
    if (seen.has(item.contentHash)) continue
    seen.add(item.contentHash)
    result.push(item)
  }
  return result
}

/**
 * 对搜索结果按 snippet 相似度去重。
 * 使用简单的 Jaccard 相似度（基于词集）。
 * 相似度 > threshold 的条目被过滤。
 */
export function dedupBySnippetSimilarity<T extends { snippet?: string }>(
  items: T[],
  threshold = 0.85,
): T[] {
  const result: T[] = []
  const snippetWordSets: Array<Set<string>> = []

  for (const item of items) {
    if (!item.snippet || item.snippet.length < 20) {
      result.push(item)
      snippetWordSets.push(new Set())
      continue
    }
    const words = new Set(item.snippet.toLowerCase().split(/\s+/).filter((w) => w.length > 2))
    let isDuplicate = false
    for (const existing of snippetWordSets) {
      if (existing.size === 0) continue
      const similarity = jaccardSimilarity(words, existing)
      if (similarity > threshold) {
        isDuplicate = true
        break
      }
    }
    if (!isDuplicate) {
      result.push(item)
      snippetWordSets.push(words)
    }
  }
  return result
}

/**
 * 综合去重：URL → contentHash → snippet 相似度。
 */
export function dedupSearchResults<T extends { url: string; contentHash?: string; snippet?: string }>(
  items: T[],
): T[] {
  const dedupedUrl = dedupByUrl(items)
  const dedupedHash = dedupByContentHash(dedupedUrl)
  const dedupedSnippet = dedupBySnippetSimilarity(dedupedHash)
  return dedupedSnippet
}

// ─── 缓存清理 ─────────────────────────────────────────────────────────

/**
 * 清理过期缓存条目。
 * 返回清理的条目数。
 */
export async function cleanExpiredCacheEntries(workspaceId?: string): Promise<number> {
  const now = new Date()
  try {
    const result = await prisma.searchCacheEntry.deleteMany({
      where: {
        expiresAt: { lt: now },
        ...(workspaceId ? { workspaceId } : {}),
      },
    })
    if (result.count > 0) {
      logger.info("[SearchCache] 清理过期缓存", { count: result.count, workspaceId })
    }
    return result.count
  } catch (err) {
    logger.warn("[SearchCache] 清理过期缓存失败", {
      error: err instanceof Error ? err.message : String(err),
    })
    return 0
  }
}

// ─── 工具函数 ─────────────────────────────────────────────────────────

function hashContent(text: string): string {
  if (!text) return ""
  return createHash("sha256").update(text).digest("hex").substring(0, 16)
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1
  let intersection = 0
  for (const x of a) {
    if (b.has(x)) intersection++
  }
  const union = a.size + b.size - intersection
  return union === 0 ? 0 : intersection / union
}

function dbEntryToCacheEntry(entry: {
  cacheKey: string
  cacheType: string
  sourceUrl: string
  accessMode: string
  excerpt: string
  contentHash: string
  title: string | null
  qualityJson: unknown
  evidenceRef: string | null
  etag: string | null
  lastModified: string | null
  fetchedAt: Date
  expiresAt: Date
}): CacheEntry {
  return {
    cacheKey: entry.cacheKey,
    cacheType: entry.cacheType as "url_fetch" | "search_query",
    sourceUrl: entry.sourceUrl,
    accessMode: entry.accessMode,
    excerpt: entry.excerpt,
    contentHash: entry.contentHash,
    title: entry.title,
    qualityJson: (entry.qualityJson as Record<string, unknown>) ?? {},
    evidenceRef: entry.evidenceRef,
    etag: entry.etag,
    lastModified: entry.lastModified,
    fetchedAt: entry.fetchedAt,
    expiresAt: entry.expiresAt,
  }
}
