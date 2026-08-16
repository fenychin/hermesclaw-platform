import { withRBAC } from "@/lib/server/api-handler"
import { dispatchNextAfterApproval } from "@/lib/server/growth/feedback-service"

export const POST = withRBAC(async (req: Request, ctx: any) => {
  const body = await req.json()
  const result = await dispatchNextAfterApproval(
    ctx.workspaceId,
    ctx.userId || "system",
    body.approvalCheckpointId,
    body.nextInput ?? {},
  )
  return Response.json({ success: true, data: result }, { status: 201 })
}, "MEMBER")
