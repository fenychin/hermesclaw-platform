import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { createPublishApproval } from "@/lib/server/content-factory/publish-approval-service"

export const POST = withRBAC(async (
  _req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string }>,
) => {
  const { id } = await routeContext.params
  const result = await createPublishApproval(ctx.workspaceId, id, ctx.userId || "system")
  return Response.json(
    { success: true, data: { task: result.task, checkpoint: result.checkpoint } },
    { status: 201 },
  )
}, "MEMBER")
