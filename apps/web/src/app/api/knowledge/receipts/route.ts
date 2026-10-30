/**
 * GET /api/knowledge/receipts —— 列出证据回执（Risk & Audit 视图只读数据源）
 */
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { buildWorkspaceContext, ForbiddenError, UnauthorizedError } from "@/lib/workspace"
import { getKnowledgeStore } from "@/lib/server/knowledge/route-shared"

export async function GET(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    const store = getKnowledgeStore(ctx.workspaceId)
    const receipts = store.listReceipts(ctx.workspaceId)
    return successResponse({ receipts: receipts.map((r) => store.serializeReceipt(r)) })
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    if (error instanceof UnauthorizedError) return errorResponse(error.message, 401)
    logger.error("GET /api/knowledge/receipts 失败", { error: error instanceof Error ? error.message : "未知错误" })
    return errorResponse("服务器内部错误")
  }
}
