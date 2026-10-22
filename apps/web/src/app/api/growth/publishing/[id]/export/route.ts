import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import {
  createExportPackage,
  listExportPackages,
} from "@/lib/server/content-factory/export-service"

export const GET = withRBAC(async (
  _req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string }>,
) => {
  const { id } = await routeContext.params
  const packages = await listExportPackages(ctx.workspaceId, { publishTaskId: id })
  return Response.json({ success: true, data: { packages } })
}, "VIEWER")

export const POST = withRBAC(async (
  _req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string }>,
) => {
  const { id } = await routeContext.params
  const pkg = await createExportPackage(ctx.workspaceId, id, ctx.userId || "system")
  return Response.json({ success: true, data: { package: pkg } }, { status: 201 })
}, "MEMBER")
