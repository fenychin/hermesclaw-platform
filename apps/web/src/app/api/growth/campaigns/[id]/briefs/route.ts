import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { listBriefs } from "@/lib/server/content-factory/brief-service"

export const GET = withRBAC(async (
  _req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string }>,
) => {
  const { id } = await routeContext.params
  const briefs = await listBriefs(ctx.workspaceId, { campaignId: id })
  return Response.json({ success: true, data: { briefs } })
}, "VIEWER")
