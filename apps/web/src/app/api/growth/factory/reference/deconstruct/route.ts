import { withRBAC } from "@/lib/server/api-handler"
import { deconstructReference } from "@/lib/server/growth/reference-service"

export const POST = withRBAC(async (req: Request, ctx: any) => {
  const body = await req.json()
  const result = await deconstructReference(ctx.workspaceId, ctx.userId || "system", {
    sourceUrl: body.sourceUrl,
    licenseNote: body.licenseNote ?? "",
    deconstruct: body.deconstruct,
    workflowRunId: body.workflowRunId ?? null,
  })
  return Response.json({ success: true, data: result }, { status: 201 })
}, "MEMBER")
