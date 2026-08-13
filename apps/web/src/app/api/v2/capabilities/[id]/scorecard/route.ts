import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { toRegistryErrorResponse } from "@/lib/server/capability-registry/registry-service"
import { getScorecard } from "@/lib/server/capability-registry/registry-query"

const err = (e: unknown) =>
  toRegistryErrorResponse(e) ?? Response.json({ success: false, error: "服务器内部错误" }, { status: 500 })

export const GET = withRBAC(async (_request, ctx, routeCtx: RouteContext<{ id: string }>) => {
  try {
    const { id } = await routeCtx.params
    return Response.json({
      success: true,
      data: await getScorecard({ workspaceId: ctx.workspaceId, policySnapshotVersion: "" }, id),
    })
  } catch (e) { return err(e) }
}, "VIEWER")
