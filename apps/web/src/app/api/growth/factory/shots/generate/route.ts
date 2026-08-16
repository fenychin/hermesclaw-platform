import { withRBAC } from "@/lib/server/api-handler"
import { generateShotCandidates } from "@/lib/server/growth/shot-service"

export const POST = withRBAC(async (req: Request, ctx: any) => {
  const body = await req.json()
  const result = await generateShotCandidates(ctx.workspaceId, ctx.userId || "system", {
    scriptId: body.scriptId,
    renderProfileId: body.renderProfileId,
    candidatesPerShot: body.candidatesPerShot,
    workflowRunId: body.workflowRunId ?? null,
  })
  return Response.json({ success: true, data: result }, { status: 201 })
}, "MEMBER")
