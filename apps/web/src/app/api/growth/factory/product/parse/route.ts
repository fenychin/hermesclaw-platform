import { withRBAC } from "@/lib/server/api-handler"
import { parseProductPage } from "@/lib/server/growth/product-service"

/** 促销视频：电商商品链接解析 → ProductSnapshot + 卖点证据 */
export const POST = withRBAC(async (req: Request, ctx: any) => {
  const body = await req.json()
  const result = await parseProductPage(ctx.workspaceId, ctx.userId || "system", {
    sourceUrl: body.sourceUrl ?? "",
    promoHints: body.promoHints ?? [],
    workflowRunId: body.workflowRunId ?? null,
  })
  return Response.json({ success: true, data: result }, { status: 201 })
}, "MEMBER")
