import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { AppException } from "@/lib/server/exceptions"
import {
  enqueueGenerationJobSchema,
  enqueueGenerationJob,
  listGenerationJobs,
} from "@/lib/server/content-factory/generation-orchestrator"

export const POST = withRBAC(async (
  req: Request,
  ctx: WorkspaceContext,
) => {
  const body = await req.json()
  const parsed = enqueueGenerationJobSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppException(
      "GENERATION_JOB_INPUT_INVALID",
      "生成任务入队参数校验失败",
      400,
      parsed.error.flatten(),
    )
  }
  const result = await enqueueGenerationJob(ctx.workspaceId, ctx.userId || "system", parsed.data)
  return Response.json({
    success: true,
    data: {
      job: result.job,
      idempotentReplay: result.idempotentReplay,
    },
  })
}, "MEMBER")

export const GET = withRBAC(async (
  req: Request,
  ctx: WorkspaceContext,
) => {
  const url = new URL(req.url)
  const limitParam = url.searchParams.get("limit")
  const jobs = await listGenerationJobs(ctx.workspaceId, {
    scriptId: url.searchParams.get("scriptId") ?? undefined,
    status: url.searchParams.get("status") ?? undefined,
    limit: limitParam ? Number(limitParam) : undefined,
  })
  return Response.json({ success: true, data: { jobs } })
}, "VIEWER")
