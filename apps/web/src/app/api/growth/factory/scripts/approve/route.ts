import { withRBAC } from "@/lib/server/api-handler"
import { requestScriptApproval } from "@/lib/server/growth/script-service"

export const POST = withRBAC(async (req: Request, ctx: any) => {
  const body = await req.json()
  const checkpoint = await requestScriptApproval(
    ctx.workspaceId,
    ctx.userId || "system",
    body.workflowRunId ?? null,
    body.taskId ?? null,
    body.scriptId,
  )
  return Response.json({ success: true, data: { checkpoint } }, { status: 201 })
}, "MEMBER")
