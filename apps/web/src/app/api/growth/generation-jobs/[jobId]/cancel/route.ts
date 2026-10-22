import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { cancelGenerationJob } from "@/lib/server/content-factory/generation-orchestrator"

export const POST = withRBAC(async (
  _req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ jobId: string }>,
) => {
  const { jobId } = await routeContext.params
  const result = await cancelGenerationJob(ctx.workspaceId, jobId, ctx.userId || "system")
  return Response.json({ success: true, data: { job: result } })
}, "MEMBER")
