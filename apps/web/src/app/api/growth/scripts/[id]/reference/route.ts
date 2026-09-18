import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { AppException } from "@/lib/server/exceptions"
import { referenceAnalysisInputSchema } from "@/lib/server/content-factory/reference-analysis"
import { analyzeAndStoreReference } from "@/lib/server/content-factory/script-factory-service"

export const POST = withRBAC(async (
  req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string }>,
) => {
  const { id } = await routeContext.params
  const body = await req.json()
  const parsed = referenceAnalysisInputSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppException(
      "SCRIPT_REFERENCE_INPUT_INVALID",
      "参考解析参数校验失败（仅接受用户填写的结构化摘要/字幕文本）",
      400,
      parsed.error.flatten(),
    )
  }
  const result = await analyzeAndStoreReference(
    ctx.workspaceId,
    id,
    ctx.userId || "system",
    parsed.data,
  )
  return Response.json({ success: true, data: result })
}, "MEMBER")
