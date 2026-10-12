import { ApiResponse } from '@/lib/server/api-response'
import { withRBAC } from '@/lib/server/api-handler'
import { resumeOrchestrationSession } from '@/lib/server/orchestrator'
import type { WorkspaceContext } from '@/lib/workspace'

export const POST = withRBAC(
  async (req: Request, ctx: WorkspaceContext, routeCtx: { params: Promise<{ sessionId: string }> }) => {
    const { sessionId } = await routeCtx.params

    let body: { approved?: boolean } = {}
    try {
      const text = await req.text()
      if (text) {
        body = JSON.parse(text)
      }
    } catch {
      // ignore
    }

    if (body.approved === undefined) {
      return ApiResponse.error("Missing 'approved' field in body", 400)
    }

    try {
      const session = await resumeOrchestrationSession(
        sessionId,
        ctx.workspaceId,
        body.approved,
        ctx.userId || 'system'
      )
      return ApiResponse.ok(session)
    } catch (err) {
      return ApiResponse.error(err instanceof Error ? err.message : String(err), 400)
    }
  },
  'MEMBER'
)
