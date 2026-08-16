import { withRBAC } from "@/lib/server/api-handler"
import { evaluateAndPropose } from "@/lib/server/growth/feedback-service"

export const POST = withRBAC(async (req: Request, ctx: any) => {
  const body = await req.json()
  const result = await evaluateAndPropose(ctx.workspaceId, ctx.userId || "system", body.workflowRunId)
  return Response.json({ success: true, data: result })
}, "MEMBER")
