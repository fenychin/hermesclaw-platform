import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { createScriptDecisionCheckpoint } from "@/lib/server/content-factory/script-factory-service"

export const POST = withRBAC(async (
  _req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string }>,
) => {
  const { id } = await routeContext.params
  const checkpoint = await createScriptDecisionCheckpoint(ctx.workspaceId, id, ctx.userId || "system")
  return Response.json({ success: true, data: { checkpoint } }, { status: 201 })
}, "MEMBER")
