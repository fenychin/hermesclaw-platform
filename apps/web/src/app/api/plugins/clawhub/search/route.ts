/**
 * GET /api/plugins/clawhub/search?q=&limit=
 * ClawHub 外接仓库实时搜索：结果为仓库排名序（上游 score 排序，透传不重排），
 * join 本地安装状态与中文文档层。上游已做第一道安全初审（trust 字段原样透传）。
 * 业务逻辑见 lib/server/clawhub-market.ts。门禁：withRBAC('VIEWER')。
 */
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { ApiResponse } from "@/lib/server/api-response"
import { handleClawhubRepoSearch } from "@/lib/server/clawhub-market"

export const GET = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  try {
    const url = new URL(request.url)
    const q = (url.searchParams.get("q") ?? "").trim()
    if (!q) return ApiResponse.error("缺少搜索关键词 q", 400)

    const limitRaw = Number(url.searchParams.get("limit") ?? 20)
    const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 50) : 20

    return await handleClawhubRepoSearch(ctx.workspaceId, q, limit)
  } catch (error) {
    return ApiResponse.error(
      error instanceof Error ? error.message : "ClawHub 仓库搜索失败",
      500
    )
  }
}, "VIEWER")
