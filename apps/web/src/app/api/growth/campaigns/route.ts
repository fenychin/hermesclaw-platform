import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { AppException } from "@/lib/server/exceptions"
import {
  createCampaignSchema,
  listCampaigns,
  createCampaign,
} from "@/lib/server/content-factory/campaign-service"

export const GET = withRBAC(async (req: Request, ctx: WorkspaceContext) => {
  const url = new URL(req.url)
  const status = url.searchParams.get("status") ?? undefined
  const includeArchived = url.searchParams.get("includeArchived") === "true"
  const campaigns = await listCampaigns(ctx.workspaceId, { status, includeArchived })
  return Response.json({ success: true, data: { campaigns } })
}, "VIEWER")

export const POST = withRBAC(async (req: Request, ctx: WorkspaceContext) => {
  const body = await req.json()
  const parsed = createCampaignSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppException(
      "CAMPAIGN_INPUT_INVALID",
      "Campaign 创建参数校验失败",
      400,
      parsed.error.flatten(),
    )
  }
  const campaign = await createCampaign(ctx.workspaceId, parsed.data)
  return Response.json({ success: true, data: { campaign } }, { status: 201 })
}, "MEMBER")
