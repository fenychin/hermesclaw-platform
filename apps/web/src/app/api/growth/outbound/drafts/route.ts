import { withRBAC } from "@/lib/server/api-handler"
import { prisma } from "@/lib/prisma"
import type { WorkspaceContext } from "@/lib/workspace"
import { generateAndStoreDraft } from "@/lib/server/growth/outreach-service"

export const GET = withRBAC(async (_req: Request, ctx: WorkspaceContext) => {
  const drafts = await prisma.outreachDraft.findMany({
    where: { workspaceId: ctx.workspaceId },
    orderBy: { createdAt: "desc" },
  })
  return Response.json({ success: true, data: { drafts } })
}, "VIEWER")

export const POST = withRBAC(async (req: Request, ctx: WorkspaceContext) => {
  const body = await req.json()
  const draft = await generateAndStoreDraft(
    ctx.workspaceId,
    ctx.userId || "system",
    body.prospectId,
    body.icpId,
    body.evidenceRefs ?? [],
    body.sellingPoints ?? [],
  )
  return Response.json({ success: true, data: { draft } }, { status: 201 })
}, "MEMBER")
