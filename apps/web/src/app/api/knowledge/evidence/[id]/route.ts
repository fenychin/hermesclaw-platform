/**
 * GET /api/knowledge/evidence/[id] —— 查询证据回执（审计链展示）
 */
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { buildWorkspaceContext, ForbiddenError, UnauthorizedError } from "@/lib/workspace"
import { getKnowledgeStore } from "@/lib/server/knowledge/route-shared"

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await buildWorkspaceContext(request)
    const { id } = await params

    const store = getKnowledgeStore(ctx.workspaceId)
    const receipt = store.getReceipt(id, ctx.workspaceId)
    if (!receipt) {
      return errorResponse("证据回执不存在或无权访问", 404)
    }

    return successResponse(store.toEvidenceReceipt(receipt))
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    if (error instanceof UnauthorizedError) return errorResponse(error.message, 401)
    logger.error("GET /api/knowledge/evidence/[id] 失败", { error: error instanceof Error ? error.message : "未知错误" })
    return errorResponse("服务器内部错误")
  }
}
