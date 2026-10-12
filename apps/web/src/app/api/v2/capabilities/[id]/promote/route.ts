import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import {
  buildGovernanceContext,
  toRegistryErrorResponse,
} from "@/lib/server/capability-registry/registry-service"
import { promoteCapability } from "@/lib/server/capability-registry/scorecard/promotion-service"
import { toEvaluationReport } from "@/lib/server/capability-registry/scorecard/scorecard-builder"
import type { CapabilityLifecycle } from "@orrix/agent-os/event-contracts"

const err = (e: unknown) =>
  toRegistryErrorResponse(e) ?? Response.json({ success: false, error: "服务器内部错误" }, { status: 500 })

/**
 * 触发能力晋升（N5 follow-up）：真实 DB 五维 Scorecard → 门禁 → 提案 + 审批单。
 * 门禁不达标（硬门禁/样本不足/软门禁失败）→ proposed=false + blockedReasons，不产审批单。
 */
export const POST = withRBAC(async (request, ctx, routeCtx: RouteContext<{ id: string }>) => {
  try {
    const { id } = await routeCtx.params
    const body = await request.json()
    const target = body?.target as CapabilityLifecycle | undefined
    if (!target) {
      return Response.json(
        { success: false, error: "CAPABILITY_VALIDATION_FAILED", message: "target 必填" },
        { status: 400 },
      )
    }

    const gctx = await buildGovernanceContext({
      workspaceId: ctx.workspaceId,
      actorId: ctx.userId,
      role: ctx.role,
    })
    const result = await promoteCapability(gctx, id, target)

    return Response.json({
      success: true,
      data: {
        proposed: result.proposed,
        blockedReasons: result.blockedReasons,
        proposal: result.proposal ?? null,
        approvalId: result.approvalId ?? null,
        scorecard: toEvaluationReport(result.scorecard),
      },
    })
  } catch (e) {
    return err(e)
  }
}, "ADMIN")
