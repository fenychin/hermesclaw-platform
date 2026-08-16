import { withRBAC } from "@/lib/server/api-handler"
import { getGrowthRunProjection } from "@/lib/server/growth/growth-projection"

export const GET = withRBAC(async (_req: Request, ctx: any, routeContext: any) => {
  const { id } = await routeContext.params
  const projection = await getGrowthRunProjection(ctx.workspaceId, id)
  if (!projection) return Response.json({ success: false, error: "运行不存在" }, { status: 404 })
  return Response.json({ success: true, data: { projection } })
}, "VIEWER")
