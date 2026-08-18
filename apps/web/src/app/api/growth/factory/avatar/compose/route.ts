import { withRBAC } from "@/lib/server/api-handler"
import { composeAvatarVideo } from "@/lib/server/growth/avatar-service"

/** 数字人：口播稿 + 形象 → 口型 TTS + 形象驱动 → MasterVideo */
export const POST = withRBAC(async (req: Request, ctx: any) => {
  const body = await req.json()
  const result = await composeAvatarVideo(ctx.workspaceId, ctx.userId || "system", {
    scriptId: body.scriptId,
    avatarId: body.avatarId ?? "ava-hostess",
    renderProfileId: body.renderProfileId,
    workflowRunId: body.workflowRunId ?? null,
  })
  return Response.json({ success: true, data: result }, { status: 201 })
}, "MEMBER")
