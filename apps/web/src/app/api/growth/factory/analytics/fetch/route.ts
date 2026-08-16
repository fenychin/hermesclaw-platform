import { withRBAC } from "@/lib/server/api-handler"
import { fetchAnalytics } from "@/lib/server/growth/analytics-service"

export const POST = withRBAC(async (req: Request, ctx: any) => {
  const body = await req.json()
  const result = await fetchAnalytics(ctx.workspaceId, ctx.userId || "system", {
    workflowRunId: body.workflowRunId,
    platform: body.platform,
    interval: body.interval ?? "24h",
    attribution: body.attribution,
  })
  return Response.json({ success: true, data: result }, { status: 201 })
}, "MEMBER")
