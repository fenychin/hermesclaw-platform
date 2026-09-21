/**
 * 营销工作室 Auto-Pilot「生成」键 API
 *
 * POST /api/growth/studio/runs/[scriptId]/generate —— 对话框关键决策①：
 * 语义 = 脚本整体审批（ApprovalCheckpoint 链，R4）+ 全镜头生成入队
 * （幂等键 studio:{scriptId}:{shotId}，首变体；N 变体 :v2..:vN）。
 * 六层门禁在服务端复核（assertScriptGeneratable），失败抛结构化 AppException 由 withRBAC 统一响应。
 * 可选 body：modelId（图像模型目录内）/ imageCount（1-4，每镜头变体数）。
 */
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { studioGenerate, studioGenerateSchema } from "@/lib/server/content-factory/studio-run-service"

export const POST = withRBAC(async (
  req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ scriptId: string }>,
) => {
  const { scriptId } = await routeContext.params
  const raw = await req.json().catch(() => ({}))
  const parsed = studioGenerateSchema.safeParse({ scriptId, ...(typeof raw === "object" && raw !== null ? raw : {}) })
  if (!parsed.success) {
    return Response.json(
      { success: false, error: parsed.error.issues.map((i) => i.message).join("; ") },
      { status: 400 },
    )
  }
  const result = await studioGenerate(ctx.workspaceId, ctx.userId || "system", scriptId, {
    modelId: parsed.data.modelId,
    imageCount: parsed.data.imageCount,
  })
  return Response.json({ success: true, data: { result } }, { status: 201 })
}, "MEMBER")
