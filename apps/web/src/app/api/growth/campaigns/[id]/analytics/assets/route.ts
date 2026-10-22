import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { getAssetPerformance } from "@/lib/server/content-factory/analytics-service"

/** 素材表现排名（封面/内容角色聚合 + possibleCauses + best/worst） */
export const GET = withRBAC(async (
  _req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string }>,
) => {
  const { id } = await routeContext.params
  const data = await getAssetPerformance(ctx.workspaceId, id)
  return Response.json({ success: true, data })
}, "VIEWER")
