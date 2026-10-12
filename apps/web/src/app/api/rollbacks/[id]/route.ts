import { withRBAC, type RouteContext } from "@/lib/server/api-handler"; import type { WorkspaceContext } from "@/lib/workspace"; import { getRollback } from "@/lib/server/rollback"

export const GET = withRBAC<RouteContext<{ id: string }>>(async (_request: Request, ctx: WorkspaceContext, routeContext: RouteContext<{ id: string }>) => {
  try {
    const { id } = await routeContext.params; if (!id) return Response.json({ success: false, error: "缺少回滚记录ID" }, { status: 400 })
    const rollback = await getRollback(id, ctx.workspaceId)
    if (!rollback) return Response.json({ success: false, error: `回滚记录未找到: ${id}` }, { status: 404 })
    return Response.json({ success: true, data: rollback })
  } catch (error) { return Response.json({ success: false, error: error instanceof Error ? error.message : "获取回滚详情失败" }, { status: 500 }) }
}, "VIEWER")
