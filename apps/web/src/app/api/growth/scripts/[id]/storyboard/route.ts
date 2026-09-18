import { z } from "zod"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { AppException } from "@/lib/server/exceptions"
import { storyboardRowsSchema } from "@/lib/server/content-factory/script-contract"
import { updateStoryboard } from "@/lib/server/content-factory/script-factory-service"

const storyboardBodySchema = z.object({
  rows: storyboardRowsSchema,
})

export const PUT = withRBAC(async (
  req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string }>,
) => {
  const { id } = await routeContext.params
  const body = await req.json()
  const parsed = storyboardBodySchema.safeParse(body)
  if (!parsed.success) {
    throw new AppException(
      "SCRIPT_STORYBOARD_INVALID",
      "Storyboard 更新参数校验失败（rows 不符合分镜 schema）",
      400,
      parsed.error.flatten(),
    )
  }
  const script = await updateStoryboard(ctx.workspaceId, id, ctx.userId || "system", parsed.data.rows)
  return Response.json({ success: true, data: { script } })
}, "MEMBER")
