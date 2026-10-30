/**
 * GET /api/plugins/clawhub/repo?sort=&limit=
 * ClawHub 外接仓库默认排名榜（clawhub.ai/plugins 市场同源公开 API）：
 * 打开页面即展示仓库排名列表（无需搜索），join 本地安装状态与中文文档层。
 * 业务逻辑见 lib/server/clawhub-market.ts。门禁：withRBAC('VIEWER')。
 */
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { ApiResponse } from "@/lib/server/api-response"
import { handleClawhubRepoList } from "@/lib/server/clawhub-market"

export const GET = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  try {
    const url = new URL(request.url)
    const sort = url.searchParams.get("sort") ?? "downloads"
    const limitRaw = Number(url.searchParams.get("limit") ?? 20)
    const limit = Number.isFinite(limitRaw)
      ? Math.min(Math.max(Math.trunc(limitRaw), 1), 50)
      : 20

    return await handleClawhubRepoList(ctx.workspaceId, sort, limit)
  } catch (error) {
    return ApiResponse.error(
      error instanceof Error ? error.message : "获取 ClawHub 仓库列表失败",
      500
    )
  }
}, "VIEWER")
