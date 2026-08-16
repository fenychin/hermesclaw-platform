import { withRBAC } from "@/lib/server/api-handler"
import { requestTestSendApproval } from "@/lib/server/growth/outreach-service"

export const POST = withRBAC(async (req: Request, ctx: any) => {
  const body = await req.json()
  const checkpoint = await requestTestSendApproval(
    ctx.workspaceId,
    ctx.userId || "system",
    body.workflowRunId ?? null,
    body.taskId ?? null,
    body.draftId,
  )
  return Response.json({ success: true, data: { checkpoint } }, { status: 201 })
}, "MEMBER")
