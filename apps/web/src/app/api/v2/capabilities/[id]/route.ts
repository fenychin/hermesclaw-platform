import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { toRegistryErrorResponse } from "@/lib/server/capability-registry/registry-service"
import { getCapability } from "@/lib/server/capability-registry/registry-query"

const err = (e: unknown) =>
  toRegistryErrorResponse(e) ?? Response.json({ success: false, error: "服务器内部错误" }, { status: 500 })

export const GET = withRBAC(async (_request, ctx, routeCtx: RouteContext<{ id: string }>) => {
  try {
    const { id } = await routeCtx.params
    const result = await getCapability({ workspaceId: ctx.workspaceId, policySnapshotVersion: "" }, id)
    if (result.kind === "ambiguous") {
      return Response.json({ success: true, data: result, multipleChoices: true }, { status: 300 })
    }
    return Response.json({ success: true, data: result })
  } catch (e) { return err(e) }
}, "VIEWER")
