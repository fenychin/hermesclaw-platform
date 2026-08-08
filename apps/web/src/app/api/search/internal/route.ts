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

const InternalSearchSchema = z.object({
  query: z.string().min(1, "query 不能为空"),
  maxEngines: z.number().int().min(1).max(5).optional(),
  fetchContent: z.boolean().optional(),
})

export const dynamic = "force-dynamic"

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

    const result = await multiSearch(parsed.data.query, maxEngines, fetchContent)

    // 返回格式与 Python research-service 的 results() 方法兼容：
    // { title, link, snippet, href }
    // 便于 Python 直接复用现有解析逻辑，无需修改 aggregator
    const results = result.results.map((r) => ({
      title: r.title,
      link: r.link,
      snippet: r.snippet,
      href: r.link, // Python 侧用 href 字段
      engine: r.engine,
    }))

    // 附加页面正文（如果 fetchContent=true）
    const pageContents = result.pageContents?.map((p) => ({
      url: p.url,
      title: p.title,
      content: p.content,
    }))

    return successResponse({
      results,
      enginesUsed: result.enginesUsed,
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
