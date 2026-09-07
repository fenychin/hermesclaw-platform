import { withRBAC } from "@/lib/server/api-handler"
import { prisma } from "@/lib/prisma"
import { editScript } from "@/lib/server/growth/script-service"
import type { WorkspaceContext } from "@/lib/workspace"

export const GET = withRBAC(async (_req: Request, ctx: WorkspaceContext, routeContext: { params: Promise<{ id: string }> }) => {
  const { id } = await routeContext.params
  const script = await prisma.videoScript.findFirst({ where: { id, workspaceId: ctx.workspaceId } })
  if (!script) return Response.json({ success: false, error: "脚本不存在" }, { status: 404 })
  return Response.json({ success: true, data: { script } })
}, "VIEWER")

export const PUT = withRBAC(async (req: Request, ctx: WorkspaceContext, routeContext: { params: Promise<{ id: string }> }) => {
  const { id } = await routeContext.params
  const body = await req.json()
  const result = await editScript(ctx.workspaceId, ctx.userId || "system", id, body.humanEdited)
  return Response.json({ success: true, data: result })
}, "MEMBER")
