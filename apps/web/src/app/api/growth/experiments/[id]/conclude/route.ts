import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { AppException } from "@/lib/server/exceptions"
import {
  concludeExperimentInputSchema,
  concludeExperiment,
} from "@/lib/server/content-factory/experiment-service"

/**
 * 实验结论（DRAFT → CONCLUDED 终态）：变体聚合 + 胜出判定 + 三分离复盘生成。
 * 重复结论返回 409 EXPERIMENT_ALREADY_CONCLUDED。
 */
export const POST = withRBAC(async (
  req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string }>,
) => {
  const { id } = await routeContext.params
  const body = await req.json().catch(() => ({}))
  const parsed = concludeExperimentInputSchema.safeParse({
    ...(body && typeof body === "object" ? body : {}),
    experimentId: id,
  })
  if (!parsed.success) {
    throw new AppException(
      "EXPERIMENT_INPUT_INVALID",
      "实验结论参数校验失败",
      400,
      parsed.error.flatten(),
    )
  }
  const data = await concludeExperiment(ctx.workspaceId, ctx.userId || "system", parsed.data)
  return Response.json({ success: true, data })
}, "MEMBER")
