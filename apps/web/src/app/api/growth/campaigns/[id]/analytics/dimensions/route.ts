import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { compareDimensions } from "@/lib/server/content-factory/analytics-service"

/** 六维归因对比（attribution 冻结快照分组；ctr 降序 null 沉底） */
export const GET = withRBAC(async (
  _req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string }>,
) => {
  const { id } = await routeContext.params
  const data = await compareDimensions(ctx.workspaceId, id)
  return Response.json({ success: true, data })
}, "VIEWER")
