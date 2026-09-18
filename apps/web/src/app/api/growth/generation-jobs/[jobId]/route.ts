import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { getGenerationJobDetail } from "@/lib/server/content-factory/generation-orchestrator"

export const GET = withRBAC(async (
  _req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ jobId: string }>,
) => {
  const { jobId } = await routeContext.params
  const detail = await getGenerationJobDetail(ctx.workspaceId, jobId)
  return Response.json({ success: true, data: detail })
}, "VIEWER")
