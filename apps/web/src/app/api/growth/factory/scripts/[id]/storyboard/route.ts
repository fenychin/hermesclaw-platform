import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { editStoryboard } from "@/lib/server/growth/script-service"

/**
 * 分镜 CRUD（管线工作台 script 环节）：
 *   PUT /api/growth/factory/scripts/[id]/storyboard
 *   body: { rows: StoryboardRow[] }
 */
export const PUT = withRBAC<RouteContext<{ id: string }>>(async (req: Request, ctx: WorkspaceContext, routeContext: RouteContext<{ id: string }>) => {
  const { id } = await routeContext.params
  const body = await req.json()
  const rows = Array.isArray(body?.rows) ? body.rows : []
  const result = await editStoryboard(ctx.workspaceId, ctx.userId || "system", id, rows)
  return Response.json({ success: true, data: result })
}, "MEMBER")
