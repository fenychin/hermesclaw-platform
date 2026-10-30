/**
 * GET /api/knowledge/queries —— 列出知识查询（Retrieval Evidence 视图只读数据源）
 */
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { buildWorkspaceContext, ForbiddenError, UnauthorizedError } from "@/lib/workspace"
import { getKnowledgeStore } from "@/lib/server/knowledge/route-shared"

export async function GET(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    const store = getKnowledgeStore(ctx.workspaceId)
    const queries = store.listQueries(ctx.workspaceId)
    return successResponse({ queries: queries.map((q) => store.serializeQuery(q)) })
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    if (error instanceof UnauthorizedError) return errorResponse(error.message, 401)
    logger.error("GET /api/knowledge/queries 失败", { error: error instanceof Error ? error.message : "未知错误" })
    return errorResponse("服务器内部错误")
  }
}
