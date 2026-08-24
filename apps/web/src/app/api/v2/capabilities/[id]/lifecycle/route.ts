import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import {
  requestLifecycleTransition,
  buildGovernanceContext,
  toRegistryErrorResponse,
} from "@/lib/server/capability-registry/registry-service"
import type { CapabilityLifecycle } from "@orrix/agent-os/event-contracts"

const err = (e: unknown) =>
  toRegistryErrorResponse(e) ?? Response.json({ success: false, error: "服务器内部错误" }, { status: 500 })

export const POST = withRBAC(async (request, ctx, routeCtx: RouteContext<{ id: string }>) => {
  try {
    const { id } = await routeCtx.params
    const body = await request.json()
    const target = body?.target as CapabilityLifecycle | undefined
    if (!target) {
      return Response.json({ success: false, error: "CAPABILITY_VALIDATION_FAILED", message: "target 必填" }, { status: 400 })
    }
    const gctx = await buildGovernanceContext({ workspaceId: ctx.workspaceId, actorId: ctx.userId, role: ctx.role })
    const result = await requestLifecycleTransition(gctx, id, target, body?.detail)
    return Response.json({ success: true, data: result })
  } catch (e) { return err(e) }
}, "ADMIN")
