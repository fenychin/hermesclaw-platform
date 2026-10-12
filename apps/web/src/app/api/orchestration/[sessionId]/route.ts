import { ApiResponse } from '@/lib/server/api-response'
import { withRBAC, type RouteContext } from '@/lib/server/api-handler'
import { getOrchestrationSession } from '@/lib/server/orchestrator'

export const GET = withRBAC<RouteContext<{ sessionId: string }>>(
  async (req, ctx, routeCtx) => {
    const { sessionId } = await routeCtx.params

    try {
      const session = await getOrchestrationSession(sessionId, ctx.workspaceId)
      if (!session) {
        return ApiResponse.error("Session not found", 404)
      }
      return ApiResponse.ok(session)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return ApiResponse.error(message, 400)
    }
  },
  'MEMBER'
)
