/**
 * POST /api/execution-proposals/[proposalId]/rollback
 * Domain: Hermes
 * Role: MEMBER
 *
 * 请求回滚执行提案。accepted 返回 202，否则 409。
 */
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { z } from "zod"
import { IdSchema } from "@orrix/agent-os/event-contracts"
import { requestRollback } from "@/lib/server/execution-proposal-service"

const RollbackRequestSchema = z.object({
  clientRequestId: IdSchema,
  rollbackReason: z.string().min(1).max(1000),
}).strict()

export const POST = withRBAC<RouteContext<{ proposalId: string }>>(
  async (request, ctx, routeContext) => {
    const { proposalId } = await routeContext.params
    let parsed
    try {
      parsed = RollbackRequestSchema.parse(await request.json())
    } catch {
      return Response.json({ success: false, error: "INVALID_REQUEST" }, { status: 400 })
    }
    const result = await requestRollback({
      workspaceId: ctx.workspaceId,
      actorId: ctx.userId ?? "system",
      proposalId,
      clientRequestId: parsed.clientRequestId,
      rollbackReason: parsed.rollbackReason,
    })
    if (result.accepted) {
      return Response.json(
        { success: true, data: result, message: "已接受回滚请求" },
        { status: 202 },
      )
    }
    return Response.json(
      { success: false, error: "ROLLBACK_REJECTED", data: result },
      { status: 409 },
    )
  },
  "MEMBER",
)
