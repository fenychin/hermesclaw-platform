/**
 * POST /api/knowledge/assets/[id]/parse —— 重新解析资产
 */
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { buildWorkspaceContext, requireWritable, ForbiddenError, UnauthorizedError } from "@/lib/workspace"
import { actorFromSession } from "@/lib/server/audit"
import { getKnowledgeStore } from "@/lib/server/knowledge/route-shared"

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await buildWorkspaceContext(request)
    requireWritable(ctx.role)
    const actor = await actorFromSession()
    const { id } = await params

    const store = getKnowledgeStore(ctx.workspaceId)
    const { asset, version } = await store.reparse(id, {
      tenantId: ctx.workspaceId,
      actorId: actor,
      workflowRunId: "kb1-parse",
      auditTraceId: `trace-parse-${id}`,
      taskId: `kb1-parse-${id}`,
    })

    return successResponse({
      assetId: asset.assetId,
      assetVersionId: version.assetVersionId,
      status: asset.status,
    })
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    if (error instanceof UnauthorizedError) return errorResponse(error.message, 401)
    logger.error("POST /api/knowledge/assets/[id]/parse 失败", { error: error instanceof Error ? error.message : "未知错误" })
    return errorResponse(error instanceof Error ? error.message : "服务器内部错误")
  }
}
