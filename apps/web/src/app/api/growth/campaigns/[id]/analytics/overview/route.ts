import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { getCampaignOverview } from "@/lib/server/content-factory/analytics-service"

/** Campaign 复盘总览（任务/素材/指标/成本四段聚合） */
export const GET = withRBAC(async (
  _req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string }>,
) => {
  const { id } = await routeContext.params
  const data = await getCampaignOverview(ctx.workspaceId, id)
  return Response.json({ success: true, data })
}, "VIEWER")
