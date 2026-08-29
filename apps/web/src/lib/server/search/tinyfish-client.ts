/**
 * TinyFish Search Client — 接入 TinyFish Search API（外部搜索引擎首选源）
 *
 * 设计要点（对齐 exa-mcp-client 的被动健康/缓存/降级模式）：
 * 1. 被动健康检查：连续失败自动降级（30 分钟冷却），恢复后自动重试
 * 2. 内存 LRU 缓存：30 分钟 TTL，避免重复查询打 TinyFish
 * 3. REST 直连：GET https://api.search.tinyfish.ai?query=...&location=...&language=...
 *    Header: X-API-Key
 * 4. 合规外发门（G2）：调用前 sanitizeOutboundQuery —
 *    - RESTRICTED 命中 → 阻断外发（Fail Closed，返回空数组 + 记审计）
 *    - PII / 内部 URL → 脱敏后外发
 *
 * TinyFish Search 响应结构：
 *   {
 *     "query": "...",
 *     "results": [{ "position": 1, "site_name": "...", "title": "...", "snippet": "...", "url": "..." }],
 *     "total_results": 10, "page": 0, "request_id": "..."
 *   }
 */

import { createHash } from "node:crypto"
import { logger } from "@/lib/logger"
import { sanitizeOutboundQuery } from "./outbound-query-sanitizer"
import {
  resolveExternalSearchPolicy,
  isClassificationAllowed,
} from "./external-search-policy"

// ─── 类型 ─────────────────────────────────────────────────────────────

export interface TinyFishSearchItem {
  position?: number
  siteName?: string
  title: string
  snippet: string
  url: string
  publishedDate?: string
}

export interface TinyFishSearchOptions {
  /** 返回结果上限（服务端切片） */
  maxResults?: number
  /** 国家/地区码（默认 auto：中文查语言推断） */
  location?: string
  /** 语言码（默认 auto） */
  language?: string
  /** 域名限定 */
  includeDomains?: string[]
  /** 排除域名 */
  excludeDomains?: string[]
  /** G5：所属工作空间；提供时按租户外发策略（开关 + 分级阈值）门控 */
  workspaceId?: string
}

interface HealthState {
  consecutiveFailures: number
  lastFailureAt: number
  cooledDownUntil: number
}

interface CacheEntry<T> {
  value: T
  expiresAt: number
}

// ─── 常量 ─────────────────────────────────────────────────────────────

const TINYFISH_SEARCH_URL = "https://api.search.tinyfish.ai"
const REQUEST_TIMEOUT_MS = 15_000
const CACHE_TTL_MS = 30 * 60 * 1000
const CACHE_MAX_ENTRIES = 500
const HEALTH_FAIL_THRESHOLD = 3
const HEALTH_COOLDOWN_MS = 30 * 60 * 1000

// ─── 进程内单例 ───────────────────────────────────────────────────────

interface TinyFishGlobalState {
  health: HealthState
  cache: Map<string, CacheEntry<unknown>>
}

function getTinyFishState(): TinyFishGlobalState {
  const g = globalThis as unknown as { __tinyfishState?: TinyFishGlobalState }
  if (!g.__tinyfishState) {
    g.__tinyfishState = {
      health: {
        consecutiveFailures: 0,
        lastFailureAt: 0,
        cooledDownUntil: 0,
      },
      cache: new Map(),
    }
  }
  return g.__tinyfishState
}

// ─── 可用性 ───────────────────────────────────────────────────────────

/** 是否配置了 TINYFISH_API_KEY */
export function isTinyfishAvailable(): boolean {
  return Boolean(process.env.TINYFISH_API_KEY?.trim())
}

/** 是否当前可用（未被降级冷却） */
export function isTinyfishHealthy(): boolean {
  const state = getTinyFishState()
  if (state.health.cooledDownUntil > 0 && Date.now() >= state.health.cooledDownUntil) {
    state.health.cooledDownUntil = 0
    state.health.consecutiveFailures = 0
  }
  return state.health.cooledDownUntil === 0
}

/** 健康状态（供 /api/search/health 使用） */
export function getTinyfishHealthStatus(): {
  available: boolean
  consecutiveFailures: number
  cooledDownUntil: number | null
  cooldownRemainingMs: number
} {
  const state = getTinyFishState()
  const healthy = isTinyfishHealthy()
  return {
    available: isTinyfishAvailable() && healthy,
    consecutiveFailures: state.health.consecutiveFailures,
    cooledDownUntil: state.health.cooledDownUntil || null,
    cooldownRemainingMs: healthy ? 0 : Math.max(0, state.health.cooledDownUntil - Date.now()),
  }
}

function recordSuccess(): void {
  const state = getTinyFishState()
  state.health.consecutiveFailures = 0
  state.health.cooledDownUntil = 0
}

function recordFailure(): void {
  const state = getTinyFishState()
  state.health.consecutiveFailures++
  state.health.lastFailureAt = Date.now()
  if (state.health.consecutiveFailures >= HEALTH_FAIL_THRESHOLD) {
    state.health.cooledDownUntil = Date.now() + HEALTH_COOLDOWN_MS
    logger.warn("[TinyFish] 连续失败触发降级", {
      failures: state.health.consecutiveFailures,
      cooldownMs: HEALTH_COOLDOWN_MS,
    })
  }
}

// ─── 内存 LRU 缓存 ────────────────────────────────────────────────────

function cacheKey(query: string, opts: TinyFishSearchOptions): string {
  const maxR = opts.maxResults ?? 5
  const loc = opts.location ?? ""
  const lang = opts.language ?? ""
  return `search:${query.trim().toLowerCase()}:${maxR}:${loc}:${lang}`
}

function cacheGet(key: string): TinyFishSearchItem[] | null {
  const state = getTinyFishState()
  const entry = state.cache.get(key)
  if (!entry) return null
  if (Date.now() >= entry.expiresAt) {
    state.cache.delete(key)
    return null
  }
  state.cache.delete(key)
  state.cache.set(key, entry)
  return entry.value as TinyFishSearchItem[]
}

function cacheSet(key: string, value: TinyFishSearchItem[]): void {
  const state = getTinyFishState()
  if (state.cache.size >= CACHE_MAX_ENTRIES) {
    const oldestKey = state.cache.keys().next().value
    if (oldestKey) state.cache.delete(oldestKey)
  }
  state.cache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS })
}

// ─── 主搜索 ───────────────────────────────────────────────────────────

interface TinyFishRawResult {
  position?: number
  site_name?: string
  title?: string
  snippet?: string
  url?: string
  date?: string
}

/**
 * 调用 TinyFish Search API。
 *
 * @param query 原始查询（内部会先走合规脱敏门）
 * @param opts 选项
 * @returns 映射后的搜索结果；RESTRICTED 阻断 / 上游失败 / 未配置 Key 均返回空数组
 */
export async function tinyfishSearch(
  query: string,
  opts: TinyFishSearchOptions = {},
): Promise<TinyFishSearchItem[]> {
  const apiKey = process.env.TINYFISH_API_KEY?.trim()
  if (!apiKey) return []

  // ─── G2 合规脱敏门 ────────────────────────────────────────────
  const gate = sanitizeOutboundQuery(query)
  if (gate.restricted) {
    // RESTRICTED 命中 → 阻断外发（Fail Closed），不落缓存
    logger.warn("[TinyFish] 查询命中 RESTRICTED，阻断外发", {
      classification: gate.classification,
      workspaceId: opts.workspaceId,
    })
    return []
  }
  const outQuery = gate.sanitizedQuery.trim()
  if (outQuery.length === 0) return []

  // ─── G5 租户开关：未启用 / 分类超阈值 → 禁止外发 ──────────────
  if (opts.workspaceId) {
    const policy = await resolveExternalSearchPolicy(opts.workspaceId)
    if (!policy.enabled) {
      logger.debug("[TinyFish] 工作空间已关闭外部搜索引擎，跳过外发", {
        workspaceId: opts.workspaceId,
      })
      return []
    }
    if (!isClassificationAllowed(gate.classification, policy.classificationCeiling)) {
      logger.debug("[TinyFish] 查询分级超出外发阈值，跳过外发", {
        workspaceId: opts.workspaceId,
        classification: gate.classification,
        ceiling: policy.classificationCeiling,
      })
      return []
    }
  }

  // ─── G4 合规审计：记脱敏后查询的 hash + 分级结果，不记明文 ──────
  const sanitizedHash = createHash("sha256").update(outQuery).digest("hex").slice(0, 16)
  if (gate.classification !== "PUBLIC") {
    // 发生过脱敏（PII/内部痕迹）→ 低置信警示级记录
    logger.warn("[TinyFish] 合规外发（脱敏）", {
      classification: gate.classification,
      sanitizedHash,
      hits: gate.hits,
    })
  } else {
    logger.debug("[TinyFish] 合规外发(PUBLIC)", { classification: gate.classification, sanitizedHash })
  }

  if (!isTinyfishHealthy()) return []

  const maxResults = Math.max(1, Math.min(20, opts.maxResults ?? 5))
  const cacheK = cacheKey(outQuery, opts)
  const cached = cacheGet(cacheK)
  if (cached) {
    logger.debug("[TinyFish] 缓存命中", { query: outQuery.slice(0, 50) })
    return cached.slice(0, maxResults)
  }

  try {
    const params = new URLSearchParams({ query: outQuery })
    if (opts.location) params.set("location", opts.location)
    if (opts.language) params.set("language", opts.language)
    if (opts.includeDomains?.length) params.set("include_domains", opts.includeDomains.join(","))
    if (opts.excludeDomains?.length) params.set("exclude_domains", opts.excludeDomains.join(","))

    const resp = await fetch(`${TINYFISH_SEARCH_URL}?${params.toString()}`, {
      method: "GET",
      headers: { "X-API-Key": apiKey, Accept: "application/json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })

    if (!resp.ok) {
      throw new Error(`TinyFish HTTP ${resp.status}`)
    }

    const data = (await resp.json()) as {
      results?: TinyFishRawResult[]
      total_results?: number
    }
    const items: TinyFishSearchItem[] = (data.results ?? [])
      .map((r) => ({
        position: r.position,
        siteName: r.site_name,
        title: (r.title ?? "").trim(),
        snippet: (r.snippet ?? "").trim(),
        url: (r.url ?? "").trim(),
        publishedDate: r.date,
      }))
      .filter((r) => r.url.length > 0 && r.url.startsWith("http"))

    if (items.length > 0) {
      cacheSet(cacheK, items)
      recordSuccess()
    }
    return items.slice(0, maxResults)
  } catch (err) {
    recordFailure()
    logger.warn("[TinyFish] 搜索失败", {
      error: err instanceof Error ? err.message : String(err),
    })
    return []
  }
}

// ─── 连通性测试（供 /api/search/health 使用）────────────────────────

export async function probeTinyfishConnectivity(): Promise<{
  ok: boolean
  latencyMs: number
  error?: string
}> {
  const start = Date.now()
  try {
    const results = await tinyfishSearch("connectivity test", { maxResults: 1 })
    const latencyMs = Date.now() - start
    return {
      ok: results.length > 0,
      latencyMs,
      error: results.length === 0 ? "empty_results" : undefined,
    }
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}