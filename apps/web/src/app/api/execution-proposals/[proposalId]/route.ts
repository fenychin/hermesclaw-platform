/**
 * GET /api/execution-proposals/:proposalId
 * Domain: Hermes
 * Role: VIEWER
 *
 * 获取执行提案详情（只读）。
 */
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { getExecutionProposal } from "@/lib/server/execution-proposal-service"

export const GET = withRBAC<RouteContext<{ proposalId: string }>>(
  async (_request, ctx, routeContext) => {
    const { proposalId } = await routeContext.params

    const proposal = await getExecutionProposal({
      workspaceId: ctx.workspaceId,
      proposalId,
    })

    if (!proposal) {
      return Response.json(
        { success: false, error: "PROPOSAL_NOT_FOUND" },
        { status: 404 },
      )
    }

    return Response.json(
      { success: true, data: proposal },
      { status: 200 },
    )
  },
  "VIEWER",
)
