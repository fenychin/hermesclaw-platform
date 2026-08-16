import { withRBAC } from "@/lib/server/api-handler"
import { prisma } from "@/lib/prisma"
import { editDraft } from "@/lib/server/growth/outreach-service"

export const GET = withRBAC(async (_req: Request, ctx: any, routeContext: any) => {
  const { id } = await routeContext.params
  const draft = await prisma.outreachDraft.findFirst({ where: { id, workspaceId: ctx.workspaceId } })
  if (!draft) return Response.json({ success: false, error: "草稿不存在" }, { status: 404 })
  return Response.json({ success: true, data: { draft } })
}, "VIEWER")

export const PUT = withRBAC(async (req: Request, ctx: any, routeContext: any) => {
  const { id } = await routeContext.params
  const body = await req.json()
  const updated = await editDraft(ctx.workspaceId, ctx.userId || "system", id, body.humanEdited)
  return Response.json({ success: true, data: { draft: updated } })
}, "MEMBER")
