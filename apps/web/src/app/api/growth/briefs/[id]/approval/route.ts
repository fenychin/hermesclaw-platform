import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { createBriefDecisionCheckpoint } from "@/lib/server/content-factory/brief-approval-service"

export const POST = withRBAC(async (
  _req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string }>,
) => {
  const { id } = await routeContext.params
  const checkpoint = await createBriefDecisionCheckpoint(ctx.workspaceId, id, ctx.userId || "system")
  return Response.json({ success: true, data: { checkpoint } }, { status: 201 })
}, "MEMBER")
