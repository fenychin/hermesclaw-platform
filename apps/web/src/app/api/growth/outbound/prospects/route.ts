import { withRBAC } from "@/lib/server/api-handler"
import { prisma } from "@/lib/prisma"
import type { WorkspaceContext } from "@/lib/workspace"
import { importProspects, scoreProspects, requestProspectListApproval } from "@/lib/server/growth/prospect-service"

export const GET = withRBAC(async (req: Request, ctx: WorkspaceContext) => {
  const prospects = await prisma.prospect.findMany({
    where: { workspaceId: ctx.workspaceId },
    orderBy: { createdAt: "desc" },
  })
  return Response.json({ success: true, data: { prospects } })
}, "VIEWER")

export const POST = withRBAC(async (req: Request, ctx: WorkspaceContext) => {
  const body = await req.json()
  const result = await importProspects(ctx.workspaceId, ctx.userId || "system", body)
  return Response.json({ success: true, data: result }, { status: 201 })
}, "MEMBER")
