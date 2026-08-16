import { withRBAC } from "@/lib/server/api-handler"
import { listShotCandidates } from "@/lib/server/growth/shot-service"

export const GET = withRBAC(async (req: Request, ctx: any) => {
  const { searchParams } = new URL(req.url)
  const scriptId = searchParams.get("scriptId")
  if (!scriptId) return Response.json({ success: false, error: "缺少 scriptId" }, { status: 400 })
  const result = await listShotCandidates(ctx.workspaceId, scriptId)
  return Response.json({ success: true, data: result })
}, "VIEWER")
