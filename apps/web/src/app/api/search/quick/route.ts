/**
 * Quick Search API — 轻量级关键词搜索
 *
 * 直接调用 multiSearch 引擎聚合搜索，返回含 snippet 的搜索结果。
 * 不走 BrowserRuntime/Playwright，适用于普通关键词搜索场景。
 *
 * 三域边界：apps/web 路由薄壳。
 */

import { z } from "zod"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { multiSearch, formatMultiSearchResult } from "@/lib/server/search/multi-search-engine"

// 2026-09-01 harness 补齐：multiSearch 最多 5 引擎聚合，长尾可达分钟级，防止默认时长被平台掐断
export const maxDuration = 330

const QuickSearchSchema = z.object({
  query: z.string().min(1, "query 不能为空"),
  maxEngines: z.number().int().min(1).max(5).optional(),
})

export const POST = withRBAC<{ params: Promise<Record<string, string>> }>(
  async (request: Request, _ctx: WorkspaceContext) => {
    const rawBody = await request.json().catch(() => null)
    if (!rawBody) return errorResponse("请求体无效", 400)
    const parsed = QuickSearchSchema.safeParse(rawBody)
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("; ")
      return errorResponse(`参数校验失败: ${detail}`, 400)
    }

    try {
      const maxEngines = parsed.data.maxEngines ?? 3
      const result = await multiSearch(parsed.data.query, maxEngines, false)

      return successResponse({
        results: result.results.slice(0, 8).map((r) => ({
          title: r.title,
          url: r.link,
          snippet: r.snippet,
          engine: r.engine,
        })),
        enginesUsed: result.enginesUsed,
        enginesFailed: result.enginesFailed,
        totalDurationMs: result.totalDurationMs,
        formattedText: formatMultiSearchResult(result, parsed.data.query),
      })
    } catch (err) {
      logger.error("[search/quick] 快速搜索失败", {
        error: err instanceof Error ? err.message : String(err),
      })
      return errorResponse("快速搜索执行失败", 500)
    }
  },
  "MEMBER",
)
