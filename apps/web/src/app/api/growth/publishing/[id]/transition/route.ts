import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { AppException } from "@/lib/server/exceptions"
import {
  publishTransitionInputSchema,
  schedulePublishTask,
  cancelPublishTask,
  retryPublishTask,
} from "@/lib/server/content-factory/publish-service"

export const POST = withRBAC(async (
  req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string }>,
) => {
  const { id } = await routeContext.params
  const actorId = ctx.userId || "system"
  const body = await req.json()
  const parsed = publishTransitionInputSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppException(
      "PUBLISH_TRANSITION_INPUT_INVALID",
      "PublishTask 状态流转参数校验失败（action 须为 schedule/cancel/retry）",
      400,
      parsed.error.flatten(),
    )
  }

  if (parsed.data.action === "schedule") {
    const task = await schedulePublishTask(ctx.workspaceId, id, actorId, parsed.data.scheduledAt)
    return Response.json({ success: true, data: { task } })
  }
  if (parsed.data.action === "cancel") {
    const task = await cancelPublishTask(ctx.workspaceId, id, actorId, parsed.data.reason)
    return Response.json({ success: true, data: { task } })
  }
  const task = await retryPublishTask(ctx.workspaceId, id, actorId)
  return Response.json({ success: true, data: { task } })
}, "MEMBER")
