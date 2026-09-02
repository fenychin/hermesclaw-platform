/**
 * Internal Search API — 供 research-service（Python）调用的统一搜索接口
 *
 * 搜索引擎统一方案（2026-08-08）：
 *   之前 Python research-service 有独立的 3 引擎降级链（Tavily→Bing→DDG），
 *   与 TS multiSearch（10 引擎 + Exa）完全独立，导致数据源不一致。
 *   现通过此端点让 Python 调用 TS multiSearch，统一数据源。
 *
 * 认证：CRON_SECRET（Bearer token，与 cron 任务一致）
 *   - research-service 容器通过 OUTBOUND_PROXY 环境变量获取代理
 *   - 认证用 CRON_SECRET，无需用户 session
 *
 * 返回格式：与 Python research-service 的 results() 方法兼容
 *   { title, link, snippet, href } — 便于 Python 直接复用现有解析逻辑
 *
 * 三域边界：apps/web 路由薄壳。
 */

import { z } from "zod"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { verifyCronSecret } from "@/lib/server/cron-auth"
import { multiSearch } from "@/lib/server/search/multi-search-engine"
import { fetchAuthoritativeNews } from "@/lib/server/search/authoritative-news-fetcher"

// 权威全球信息源 + 即时社媒域名（2026-08-30 信息源扩展）：TinyFish include_domains 定向
const AUTHORITY_GLOBAL_DOMAINS = [
  "reuters.com",
  "bloomberg.com",
  "apnews.com",
  "ft.com",
  "bbc.com",
  "wsj.com",
  "economist.com",
  "x.com",
  "reddit.com",
  "linkedin.com",
  "youtube.com",
]

const InternalSearchSchema = z.object({
  query: z.string().min(1, "query 不能为空"),
  maxEngines: z.number().int().min(1).max(5).optional(),
  fetchContent: z.boolean().optional(),
})

export const dynamic = "force-dynamic"

// 2026-09-01 harness 补齐：此端点被 Python 流式执行的每个子问题同步等待，
// 被默认时长掐断 = 子查询假死 → 连带触发全局 deadline。放宽到与 stream 对齐。
export const maxDuration = 330

export async function POST(request: Request) {
  // 内部 API 认证：CRON_SECRET（与 cron 任务一致）
  const authError = verifyCronSecret(request)
  if (authError) return authError

  const rawBody = await request.json().catch(() => null)
  if (!rawBody) return errorResponse("请求体无效", 400)

  const parsed = InternalSearchSchema.safeParse(rawBody)
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ")
    return errorResponse(`参数校验失败: ${detail}`, 400)
  }

  try {
    const maxEngines = parsed.data.maxEngines ?? 3
    const fetchContent = parsed.data.fetchContent ?? false

    // 2026-08-30 信息源扩展：multiSearch（主）并行 权威媒体 RSS + TinyFish 权威全球源定向，
    // 让深研（Python /research 经本端点）的中文 query 也能获得 Reuters/Bloomberg/X/Reddit 等全球权威源。
    const result = await multiSearch(parsed.data.query, maxEngines, fetchContent)

    const authorityPromise = (async () => {
      try {
        const entity = parsed.data.query.slice(0, 40)
        return await fetchAuthoritativeNews(entity, 6)
      } catch {
        return []
      }
    })()

    const tinyfishAuthorityPromise = (async () => {
      try {
        const { tinyfishSearch, isTinyfishAvailable } = await import("@/lib/server/search/tinyfish-client")
        if (!isTinyfishAvailable()) return []
        return (await tinyfishSearch(parsed.data.query, {
          maxResults: 4,
          includeDomains: AUTHORITY_GLOBAL_DOMAINS,
          location: "global",
        })).map((r) => ({
          title: `[全球权威] ${r.title}`,
          link: r.url,
          snippet: r.snippet,
          engine: "TinyFish权威",
        }))
      } catch {
        return []
      }
    })()

    const [authorityResults, tinyfishAuthority] = await Promise.all([authorityPromise, tinyfishAuthorityPromise])

    // 返回格式与 Python research-service 的 results() 方法兼容：
    // { title, link, snippet, href }
    // 便于 Python 直接复用现有解析逻辑，无需修改 aggregator
    const baseResults = result.results.map((r) => ({
      title: r.title,
      link: r.link,
      snippet: r.snippet,
      href: r.link, // Python 侧用 href 字段
      engine: r.engine,
    }))
    // 权威源去重合并到最前（优先于通用引擎）
    const results = [
      ...authorityResults.map((r) => ({
        title: `[权威媒体] ${r.title}`,
        link: r.link,
        snippet: r.snippet,
        href: r.link,
        engine: r.engine,
      })),
      ...tinyfishAuthority,
      ...baseResults,
    ]

    // 附加页面正文（如果 fetchContent=true）
    const pageContents = result.pageContents?.map((p) => ({
      url: p.url,
      title: p.title,
      content: p.content,
    }))

    return successResponse({
      results,
      enginesUsed: [...new Set(result.enginesUsed.concat(authorityResults.length ? ["权威媒体RSS"] : [], tinyfishAuthority.length ? ["TinyFish权威"] : []))],
      enginesFailed: result.enginesFailed,
      totalDurationMs: result.totalDurationMs,
      pageContents,
    })
  } catch (err) {
    logger.error("[search/internal] 内部搜索失败", {
      error: err instanceof Error ? err.message : String(err),
      query: parsed.data.query.slice(0, 100),
    })
    return errorResponse("内部搜索执行失败", 500)
  }
}
