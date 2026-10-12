import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { AppException } from "@/lib/server/exceptions"
import {
  updateScriptInputSchema,
  getScript,
  updateScript,
} from "@/lib/server/content-factory/script-factory-service"

export const GET = withRBAC(async (
  _req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string }>,
) => {
  const { id } = await routeContext.params
  const script = await getScript(ctx.workspaceId, id)
  return Response.json({ success: true, data: { script } })
}, "VIEWER")

export const PATCH = withRBAC(async (
  req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string }>,
) => {
  const { id } = await routeContext.params
  const body = await req.json()
  const parsed = updateScriptInputSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppException(
      "SCRIPT_INPUT_INVALID",
      "Script 更新参数校验失败",
      400,
      parsed.error.flatten(),
    )
  }
  const script = await updateScript(ctx.workspaceId, id, ctx.userId || "system", parsed.data)
  return Response.json({ success: true, data: { script } })
}, "MEMBER")
