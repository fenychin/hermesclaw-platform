/**
 * POST /api/execution-proposals/[proposalId]/cancel
 * Domain: Hermes
 * Role: MEMBER
 *
 * 取消执行提案。accepted 返回 202，否则 409。
 */
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { z } from "zod"
import { IdSchema } from "@orrix/agent-os/event-contracts"
import { cancelExecutionProposal } from "@/lib/server/execution-proposal-service"

const CancelRequestSchema = z.object({ clientRequestId: IdSchema }).strict()

export const POST = withRBAC<RouteContext<{ proposalId: string }>>(
  async (request, ctx, routeContext) => {
    const { proposalId } = await routeContext.params
    let parsed
    try {
      parsed = CancelRequestSchema.parse(await request.json())
    } catch {
      return Response.json(
        { success: false, error: "INVALID_REQUEST" },
        { status: 400 },
      )
    }
    const result = await cancelExecutionProposal({
      workspaceId: ctx.workspaceId,
      actorId: ctx.userId ?? "system",
      proposalId,
      clientRequestId: parsed.clientRequestId,
    })
    if (result.accepted) {
      return Response.json(
        { success: true, data: result, message: "已接受取消请求" },
        { status: 202 },
      )
    }
    return Response.json(
      { success: false, error: "CANCEL_REJECTED", data: result },
      { status: 409 },
    )
  },
  "MEMBER",
)
