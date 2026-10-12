import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { AppException } from "@/lib/server/exceptions"
import {
  getScript,
  assertScriptGeneratable,
} from "@/lib/server/content-factory/script-factory-service"

export const GET = withRBAC(async (
  _req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string }>,
) => {
  const { id } = await routeContext.params
  const script = await getScript(ctx.workspaceId, id)
  try {
    await assertScriptGeneratable(ctx.workspaceId, script)
    return Response.json({
      success: true,
      data: { scriptId: id, generatable: true, blockers: [] },
    })
  } catch (err) {
    if (err instanceof AppException) {
      return Response.json({
        success: true,
        data: {
          scriptId: id,
          generatable: false,
          blockers: [
            { code: err.errorCode, message: err.message, details: err.details },
          ],
        },
      })
    }
    throw err
  }
}, "VIEWER")
