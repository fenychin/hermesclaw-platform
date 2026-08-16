import { withRBAC } from "@/lib/server/api-handler"
import { composeMaster } from "@/lib/server/growth/compose-service"

export const POST = withRBAC(async (req: Request, ctx: any) => {
  const body = await req.json()
  const result = await composeMaster(ctx.workspaceId, ctx.userId || "system", {
    scriptId: body.scriptId,
    brandKitId: body.brandKitId,
    workflowRunId: body.workflowRunId ?? null,
  })
  return Response.json({ success: true, data: result }, { status: 201 })
}, "MEMBER")
