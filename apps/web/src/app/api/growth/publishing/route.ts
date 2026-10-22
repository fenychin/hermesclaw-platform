import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { AppException } from "@/lib/server/exceptions"
import {
  createPublishTaskInputSchema,
  listPublishTasks,
  createPublishTask,
} from "@/lib/server/content-factory/publish-service"

export const GET = withRBAC(async (req: Request, ctx: WorkspaceContext) => {
  const url = new URL(req.url)
  const status = url.searchParams.get("status") ?? undefined
  const campaignId = url.searchParams.get("campaignId") ?? undefined
  const scriptId = url.searchParams.get("scriptId") ?? undefined
  const tasks = await listPublishTasks(ctx.workspaceId, { status, campaignId, scriptId })
  return Response.json({ success: true, data: { tasks } })
}, "VIEWER")

export const POST = withRBAC(async (req: Request, ctx: WorkspaceContext) => {
  const body = await req.json()
  const parsed = createPublishTaskInputSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppException(
      "PUBLISH_TASK_INPUT_INVALID",
      "PublishTask 创建参数校验失败",
      400,
      parsed.error.flatten(),
    )
  }
  const task = await createPublishTask(ctx.workspaceId, ctx.userId || "system", parsed.data)
  return Response.json({ success: true, data: { task } }, { status: 201 })
}, "MEMBER")
