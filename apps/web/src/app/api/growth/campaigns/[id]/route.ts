import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { AppException } from "@/lib/server/exceptions"
import {
  updateCampaignSchema,
  getCampaign,
  updateCampaign,
} from "@/lib/server/content-factory/campaign-service"

export const GET = withRBAC(async (
  _req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string }>,
) => {
  const { id } = await routeContext.params
  const campaign = await getCampaign(ctx.workspaceId, id)
  return Response.json({ success: true, data: { campaign } })
}, "VIEWER")

export const PATCH = withRBAC(async (
  req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string }>,
) => {
  const { id } = await routeContext.params
  const body = await req.json()
  const parsed = updateCampaignSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppException(
      "CAMPAIGN_INPUT_INVALID",
      "Campaign 更新参数校验失败",
      400,
      parsed.error.flatten(),
    )
  }
  const campaign = await updateCampaign(ctx.workspaceId, id, parsed.data)
  return Response.json({ success: true, data: { campaign } })
}, "MEMBER")
