import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { getProjectDetail, getStudioProjectDetail } from "@/lib/server/growth/projects-service"

/**
 * 项目详情（P2-2 点行钻入 · 单轮运行视图）
 * GET /api/growth/factory/projects/[runId]
 */
export const GET = withRBAC<RouteContext<{ runId: string }>>(
  async (_req, ctx, routeContext) => {
    const { runId } = await routeContext.params
    // 双域：legacy workflow 轮优先，未命中回落 studio 战役详情（闭环批次 B）
    const detail = (await getProjectDetail(ctx.workspaceId, runId)) ?? (await getStudioProjectDetail(ctx.workspaceId, runId))
    if (!detail) return Response.json({ success: false, error: "运行记录不存在" }, { status: 404 })
    return Response.json({ success: true, data: detail })
  },
  "VIEWER",
)
