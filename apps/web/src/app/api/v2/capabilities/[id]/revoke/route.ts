import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import {
  revokeCapability,
  buildGovernanceContext,
  toRegistryErrorResponse,
} from "@/lib/server/capability-registry/registry-service"

const err = (e: unknown) =>
  toRegistryErrorResponse(e) ?? Response.json({ success: false, error: "服务器内部错误" }, { status: 500 })

/**
 * 立即撤销能力（任意 → revoked，N1-R1）。
 * 紧急 kill switch：无需审批立即生效，reason 必填，24h 内补审（service 层标记 needsPostApproval）。
 */
export const POST = withRBAC(async (request, ctx, routeCtx: RouteContext<{ id: string }>) => {
  try {
    const { id } = await routeCtx.params
    const body = await request.json()
    const reason = body?.reason
    if (!reason || !String(reason).trim()) {
      return Response.json(
        { success: false, error: "CAPABILITY_VALIDATION_FAILED", message: "撤销原因 reason 必填" },
        { status: 400 },
      )
    }
    const gctx = await buildGovernanceContext({ workspaceId: ctx.workspaceId, actorId: ctx.userId, role: ctx.role })
    await revokeCapability(gctx, id, String(reason))
    return Response.json({ success: true, data: { implementationId: id, lifecycle: "revoked" } })
  } catch (e) { return err(e) }
}, "ADMIN")
