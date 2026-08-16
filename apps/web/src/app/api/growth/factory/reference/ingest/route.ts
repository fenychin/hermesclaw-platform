import { withRBAC } from "@/lib/server/api-handler"
import { ingestReference } from "@/lib/server/growth/reference-service"

export const POST = withRBAC(async (req: Request, ctx: any) => {
  const body = await req.json()
  const result = await ingestReference(ctx.workspaceId, ctx.userId || "system", {
    type: body.type,
    sourceUrl: body.sourceUrl,
    uploadedAssetId: body.uploadedAssetId,
    licenseNote: body.licenseNote ?? "",
  })
  return Response.json({ success: true, data: result }, { status: 201 })
}, "MEMBER")
