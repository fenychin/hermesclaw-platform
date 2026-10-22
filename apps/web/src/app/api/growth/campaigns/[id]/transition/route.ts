import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { AppException } from "@/lib/server/exceptions"
import {
  transitionCampaignSchema,
  transitionCampaign,
} from "@/lib/server/content-factory/campaign-service"

export const POST = withRBAC(async (
  req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string }>,
) => {
  const { id } = await routeContext.params
  const body = await req.json()
  const parsed = transitionCampaignSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppException(
      "CAMPAIGN_INPUT_INVALID",
      "Campaign 状态流转参数校验失败",
      400,
      parsed.error.flatten(),
    )
  }
  const campaign = await transitionCampaign(
    ctx.workspaceId,
    id,
    parsed.data.toStatus,
    ctx.userId || "system",
  )
  return Response.json({ success: true, data: { campaign } })
}, "MEMBER")
