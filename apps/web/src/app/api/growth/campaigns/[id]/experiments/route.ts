import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { AppException } from "@/lib/server/exceptions"
import {
  createExperimentInputSchema,
  createExperiment,
  listExperiments,
} from "@/lib/server/content-factory/experiment-service"

/** 实验列表（?campaignId 可选过滤） */
export const GET = withRBAC(async (
  req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string }>,
) => {
  const { id } = await routeContext.params
  const { searchParams } = new URL(req.url)
  const scopedCampaignId = searchParams.get("campaignId") ?? id
  const experiments = await listExperiments(ctx.workspaceId, scopedCampaignId)
  // 响应形状与 campaigns 端点惯例一致（对象包裹），UI 读 data.experiments
  return Response.json({ success: true, data: { experiments } })
}, "VIEWER")

/** 创建实验（显式圈选 + 自动圈选 + 互斥校验；审计在服务层） */
export const POST = withRBAC(async (
  req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string }>,
) => {
  const { id } = await routeContext.params
  const body = await req.json()
  const parsed = createExperimentInputSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppException(
      "EXPERIMENT_INPUT_INVALID",
      "实验创建参数校验失败",
      400,
      parsed.error.flatten(),
    )
  }
  const data = await createExperiment(ctx.workspaceId, ctx.userId || "system", {
    ...parsed.data,
    campaignId: id,
  })
  return Response.json({ success: true, data }, { status: 201 })
}, "MEMBER")
