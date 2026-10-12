import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { listIcpProfiles, createIcpProfile } from "@/lib/server/growth/icp-service"

export const GET = withRBAC(async (_req: Request, ctx: WorkspaceContext) => {
  const profiles = await listIcpProfiles(ctx.workspaceId)
  return Response.json({ success: true, data: { profiles } })
}, "VIEWER")

export const POST = withRBAC(async (req: Request, ctx: WorkspaceContext) => {
  const body = await req.json()
  const created = await createIcpProfile(ctx.workspaceId, ctx.userId || "system", body)
  return Response.json({ success: true, data: { profile: created } }, { status: 201 })
}, "MEMBER")
