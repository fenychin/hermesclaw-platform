import { withRBAC } from "@/lib/server/api-handler"
import { generateImages } from "@/lib/server/growth/image-gen-service"

/** 图像生成：prompt → 批量候选（RenderProfile 路由 + 成本熔断） */
export const POST = withRBAC(async (req: Request, ctx: any) => {
  const body = await req.json()
  const result = await generateImages(ctx.workspaceId, ctx.userId || "system", {
    prompt: body.prompt ?? "",
    model: body.model ?? "",
    aspectRatio: body.aspectRatio,
    resolution: body.resolution,
    count: body.count,
    negativePrompt: body.negativePrompt,
    referenceAssetId: body.referenceAssetId,
    workflowRunId: body.workflowRunId ?? null,
  })
  return Response.json({ success: true, data: result }, { status: 201 })
}, "MEMBER")
