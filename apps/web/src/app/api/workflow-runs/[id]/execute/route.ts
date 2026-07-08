import { ApiResponse } from '@/lib/server/api-response'
import { withRBAC } from '@/lib/server/api-handler'
import { actorFromSession } from '@/lib/server/audit'
import { dispatchWorkflowRunExecution } from '@/lib/server/workflow-execute-service'

export const POST = withRBAC(
  async (req: Request, ctx: any, routeCtx: any) => {
    const { id } = await routeCtx.params
    const actor = await actorFromSession()

    const { runId } = await dispatchWorkflowRunExecution({
      runId: id,
      workspaceId: ctx.workspaceId,
      actor,
    })

    return ApiResponse.ok({ runId })
  },
  'MEMBER'
)
