import { withRBAC } from "@/lib/server/api-handler"
import { prisma } from "@/lib/prisma"
import { generateAndStoreScript } from "@/lib/server/growth/script-service"

export const GET = withRBAC(async (_req: Request, ctx: any) => {
  const scripts = await prisma.videoScript.findMany({
    where: { workspaceId: ctx.workspaceId },
    orderBy: { createdAt: "desc" },
  })
  return Response.json({ success: true, data: { scripts } })
}, "VIEWER")

export const POST = withRBAC(async (req: Request, ctx: any) => {
  const body = await req.json()
  const result = await generateAndStoreScript(ctx.workspaceId, ctx.userId || "system", body)
  return Response.json({ success: true, data: result }, { status: 201 })
}, "MEMBER")
