import { withRBAC } from "@/lib/server/api-handler"
import { selectCover } from "@/lib/server/growth/compose-service"

export const POST = withRBAC(async (req: Request, ctx: any) => {
  const body = await req.json()
  const result = await selectCover(ctx.workspaceId, ctx.userId || "system", body.masterVideoId, body.coverImageId)
  return Response.json({ success: true, data: result })
}, "MEMBER")
