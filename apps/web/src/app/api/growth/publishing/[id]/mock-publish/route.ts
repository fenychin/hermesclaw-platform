import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { AppException } from "@/lib/server/exceptions"
import {
  mockPublishInputSchema,
  mockPublish,
} from "@/lib/server/content-factory/mock-publisher"

export const POST = withRBAC(async (
  req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string }>,
) => {
  const { id } = await routeContext.params
  const body = await req.json()
  const parsed = mockPublishInputSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppException(
      "MOCK_PUBLISH_INPUT_INVALID",
      "模拟发布参数校验失败（outcome 须为 success/failure/timeout）",
      400,
      parsed.error.flatten(),
    )
  }
  const task = await mockPublish(ctx.workspaceId, id, ctx.userId || "system", parsed.data)
  return Response.json({ success: true, data: { task } })
}, "MEMBER")
