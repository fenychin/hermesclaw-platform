import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { AppException } from "@/lib/server/exceptions"
import {
  updateBriefInputSchema,
  getBrief,
  updateBrief,
} from "@/lib/server/content-factory/brief-service"

export const GET = withRBAC(async (
  _req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string }>,
) => {
  const { id } = await routeContext.params
  const brief = await getBrief(ctx.workspaceId, id)
  return Response.json({ success: true, data: { brief } })
}, "VIEWER")

export const PATCH = withRBAC(async (
  req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string }>,
) => {
  const { id } = await routeContext.params
  const body = await req.json()
  const parsed = updateBriefInputSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppException(
      "BRIEF_INPUT_INVALID",
      "CreativeBrief 更新参数校验失败",
      400,
      parsed.error.flatten(),
    )
  }
  const brief = await updateBrief(ctx.workspaceId, id, ctx.userId || "system", parsed.data)
  return Response.json({ success: true, data: { brief } })
}, "MEMBER")
