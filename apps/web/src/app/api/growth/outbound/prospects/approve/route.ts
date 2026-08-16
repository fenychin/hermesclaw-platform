import { withRBAC } from "@/lib/server/api-handler"
import { requestProspectListApproval } from "@/lib/server/growth/prospect-service"

export const POST = withRBAC(async (req: Request, ctx: any) => {
  const body = await req.json()
  const checkpoint = await requestProspectListApproval(
    ctx.workspaceId,
    ctx.userId || "system",
    body.workflowRunId ?? null,
    body.taskId ?? null,
    body.prospectIds ?? [],
  )
  return Response.json({ success: true, data: { checkpoint } }, { status: 201 })
}, "MEMBER")
