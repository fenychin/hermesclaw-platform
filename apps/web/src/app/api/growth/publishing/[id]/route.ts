import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { AppException } from "@/lib/server/exceptions"
import {
  updatePublishTaskInputSchema,
  getPublishTask,
  updatePublishTask,
} from "@/lib/server/content-factory/publish-service"

export const GET = withRBAC(async (
  _req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string }>,
) => {
  const { id } = await routeContext.params
  const task = await getPublishTask(ctx.workspaceId, id)
  return Response.json({ success: true, data: { task } })
}, "VIEWER")

export const PATCH = withRBAC(async (
  req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string }>,
) => {
  const { id } = await routeContext.params
  const body = await req.json()
  const parsed = updatePublishTaskInputSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppException(
      "PUBLISH_TASK_INPUT_INVALID",
      "PublishTask 更新参数校验失败",
      400,
      parsed.error.flatten(),
    )
  }
  const task = await updatePublishTask(ctx.workspaceId, id, ctx.userId || "system", parsed.data)
  return Response.json({ success: true, data: { task } })
}, "MEMBER")
