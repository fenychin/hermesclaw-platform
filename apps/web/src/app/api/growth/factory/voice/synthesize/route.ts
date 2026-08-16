import { withRBAC } from "@/lib/server/api-handler"
import { synthesizeVoiceTracks } from "@/lib/server/growth/voice-service"

export const POST = withRBAC(async (req: Request, ctx: any) => {
  const body = await req.json()
  const result = await synthesizeVoiceTracks(ctx.workspaceId, ctx.userId || "system", {
    scriptId: body.scriptId,
    voiceProfileId: body.voiceProfileId,
    qualityScore: body.qualityScore,
    workflowRunId: body.workflowRunId ?? null,
  })
  return Response.json({ success: true, data: result }, { status: 201 })
}, "MEMBER")
