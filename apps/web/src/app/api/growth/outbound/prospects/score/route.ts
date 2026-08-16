import { withRBAC } from "@/lib/server/api-handler"
import { scoreProspects } from "@/lib/server/growth/prospect-service"

export const POST = withRBAC(async (req: Request, ctx: any) => {
  const body = await req.json()
  const result = await scoreProspects(
    ctx.workspaceId,
    ctx.userId || "system",
    body.icpId,
    body.prospectIds,
    body.modelVersion || "growth-scoring-v1",
  )
  return Response.json({ success: true, data: result })
}, "MEMBER")
