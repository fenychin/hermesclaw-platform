import { withRBAC } from "@/lib/server/api-handler"
import { generateCoverCandidates, selectCover } from "@/lib/server/growth/compose-service"

export const POST = withRBAC(async (req: Request, ctx: any) => {
  const body = await req.json()
  const result = await generateCoverCandidates(ctx.workspaceId, ctx.userId || "system", body.masterVideoId, body.count ?? 3)
  return Response.json({ success: true, data: result }, { status: 201 })
}, "MEMBER")
