import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { AppException } from "@/lib/server/exceptions"
import {
  proposeNextRoundInputSchema,
  proposeNextRound,
} from "@/lib/server/content-factory/analytics-service"

/**
 * 下一轮一键创建（注入 5）：复制源战役 → PLANNED → 复盘信号注入 Brief 派发。
 * 新战役停留在 PLANNED，进 P3 人工确认流，不自动生产。
 */
export const POST = withRBAC(async (
  req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string }>,
) => {
  const { id } = await routeContext.params
  const body = await req.json().catch(() => ({}))
  const parsed = proposeNextRoundInputSchema.safeParse({
    ...(body && typeof body === "object" ? body : {}),
    sourceCampaignId: id,
  })
  if (!parsed.success) {
    throw new AppException(
      "NEXT_ROUND_INPUT_INVALID",
      "下一轮创建参数校验失败",
      400,
      parsed.error.flatten(),
    )
  }
  const result = await proposeNextRound(
    ctx.workspaceId,
    ctx.userId || "system",
    parsed.data,
  )
  return Response.json({ success: true, data: result }, { status: 201 })
}, "MEMBER")
