import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { getExperiment } from "@/lib/server/content-factory/experiment-service"

/** 实验详情（含三分离复盘 retrospective 全文） */
export const GET = withRBAC(async (
  _req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string }>,
) => {
  const { id } = await routeContext.params
  const data = await getExperiment(ctx.workspaceId, id)
  return Response.json({ success: true, data })
}, "VIEWER")
