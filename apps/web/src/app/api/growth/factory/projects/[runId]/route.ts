import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { getProjectDetail } from "@/lib/server/growth/projects-service"

/**
 * 项目详情（P2-2 点行钻入 · 单轮运行视图）
 * GET /api/growth/factory/projects/[runId]
 */
export const GET = withRBAC<RouteContext<{ runId: string }>>(
  async (_req, ctx, routeContext) => {
    const { runId } = await routeContext.params
    const detail = await getProjectDetail(ctx.workspaceId, runId)
    if (!detail) return Response.json({ success: false, error: "运行记录不存在" }, { status: 404 })
    return Response.json({ success: true, data: detail })
  },
  "VIEWER",
)
