import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { AppException } from "@/lib/server/exceptions"
import {
  decideShotInputSchema,
  decideShot,
} from "@/lib/server/content-factory/script-factory-service"

export const POST = withRBAC(async (
  req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string; shotId: string }>,
) => {
  const { id, shotId } = await routeContext.params
  const body = await req.json()
  const parsed = decideShotInputSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppException(
      "SCRIPT_SHOT_DECISION_INVALID",
      "镜头裁决参数校验失败（decision 必须为 approved/rejected/changes_requested）",
      400,
      parsed.error.flatten(),
    )
  }
  const script = await decideShot(ctx.workspaceId, id, shotId, ctx.userId || "system", parsed.data)
  return Response.json({ success: true, data: { script } })
}, "MEMBER")
