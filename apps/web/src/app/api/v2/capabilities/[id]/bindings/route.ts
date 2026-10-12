import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import {
  upsertBinding,
  buildGovernanceContext,
  toRegistryErrorResponse,
} from "@/lib/server/capability-registry/registry-service"
import { listBindings } from "@/lib/server/capability-registry/registry-query"

const err = (e: unknown) =>
  toRegistryErrorResponse(e) ?? Response.json({ success: false, error: "服务器内部错误" }, { status: 500 })

export const GET = withRBAC(async (_request, ctx, routeCtx: RouteContext<{ id: string }>) => {
  try {
    const { id } = await routeCtx.params
    return Response.json({
      success: true,
      data: await listBindings({ workspaceId: ctx.workspaceId, policySnapshotVersion: "" }, id),
    })
  } catch (e) { return err(e) }
}, "VIEWER")

export const POST = withRBAC(async (request, ctx, routeCtx: RouteContext<{ id: string }>) => {
  try {
    const { id } = await routeCtx.params
    const gctx = await buildGovernanceContext({ workspaceId: ctx.workspaceId, actorId: ctx.userId, role: ctx.role })
    const result = await upsertBinding(gctx, id, await request.json())
    return Response.json({ success: true, data: result })
  } catch (e) { return err(e) }
}, "ADMIN")
