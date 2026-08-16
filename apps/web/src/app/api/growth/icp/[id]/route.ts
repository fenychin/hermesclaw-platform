import { withRBAC } from "@/lib/server/api-handler"
import { getIcpProfile, updateIcpProfile, deleteIcpProfile } from "@/lib/server/growth/icp-service"

export const GET = withRBAC(async (_req: Request, ctx: any, routeContext: any) => {
  const { id } = await routeContext.params
  const profile = await getIcpProfile(ctx.workspaceId, id)
  if (!profile) return Response.json({ success: false, error: "ICP 画像不存在" }, { status: 404 })
  return Response.json({ success: true, data: { profile } })
}, "VIEWER")

export const PUT = withRBAC(async (req: Request, ctx: any, routeContext: any) => {
  const { id } = await routeContext.params
  const body = await req.json()
  const updated = await updateIcpProfile(ctx.workspaceId, ctx.userId || "system", id, body)
  if (!updated) return Response.json({ success: false, error: "ICP 画像不存在" }, { status: 404 })
  return Response.json({ success: true, data: { profile: updated } })
}, "MEMBER")

export const DELETE = withRBAC(async (_req: Request, ctx: any, routeContext: any) => {
  const { id } = await routeContext.params
  const deleted = await deleteIcpProfile(ctx.workspaceId, ctx.userId || "system", id)
  if (!deleted) return Response.json({ success: false, error: "ICP 画像不存在" }, { status: 404 })
  return Response.json({ success: true, data: { deleted: true } })
}, "ADMIN")
