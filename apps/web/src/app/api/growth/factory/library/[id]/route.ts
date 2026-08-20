import { withRBAC } from "@/lib/server/api-handler"
import { deleteHotReference } from "@/lib/server/growth/hot-reference-service"

/** 删除爆款记录（无法归档/失效时清理） */
export const DELETE = withRBAC(async (_req: Request, ctx: any, routeContext: any) => {
  const { id } = await routeContext.params
  const result = await deleteHotReference(ctx.workspaceId, id)
  return Response.json({ success: true, data: result })
}, "MEMBER")
