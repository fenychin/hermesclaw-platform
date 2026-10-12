/**
 * POST /api/execution-proposals/:proposalId/dispatch
 * Domain: Hermes
 * Role: MEMBER
 *
 * 调度执行提案。
 * dispatch 返回 202 只能表示 queued / accepted，不能表示 completed。
 * dispatch API 不接受 connectorId、URL、recipient、raw connector payload 覆盖。
 */
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { ExecutionProposalDispatchRequestSchema } from "@orrix/agent-os/event-contracts"
import { dispatchExecutionProposal } from "@/lib/server/execution-proposal-dispatch-service"

export const POST = withRBAC<RouteContext<{ proposalId: string }>>(
  async (request, ctx, routeContext) => {
    const { proposalId } = await routeContext.params

    // .strict() 会拒绝多余字段（如 connectorId/URL/recipient/raw connector payload）
    let parsed
    try {
      parsed = ExecutionProposalDispatchRequestSchema.parse(await request.json())
    } catch {
      return Response.json(
        { success: false, error: "INVALID_REQUEST" },
        { status: 400 },
      )
    }

    const result = await dispatchExecutionProposal({
      workspaceId: ctx.workspaceId,
      actorId: ctx.userId ?? "system",
      proposalId,
      clientRequestId: parsed.clientRequestId,
      confirmationToken: parsed.confirmationToken,
    })

    if (result.accepted) {
      return Response.json(
        { success: true, data: result, message: "已接受调度请求" },
        { status: 202 },
      )
    }

    return Response.json(
      { success: false, error: "DISPATCH_REJECTED", data: result },
      { status: 409 },
    )
  },
  "MEMBER",
)
