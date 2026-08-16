import { withRBAC } from "@/lib/server/api-handler"
import { requestNextApproval } from "@/lib/server/growth/feedback-service"

export const POST = withRBAC(async (req: Request, ctx: any) => {
  const body = await req.json()
  const checkpoint = await requestNextApproval(
    ctx.workspaceId,
    ctx.userId || "system",
    body.workflowRunId ?? null,
    body.taskId ?? null,
    body.suggestion,
  )
  return Response.json({ success: true, data: { checkpoint } }, { status: 201 })
}, "MEMBER")
