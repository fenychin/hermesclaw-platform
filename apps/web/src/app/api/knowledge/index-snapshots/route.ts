/**
 * GET /api/knowledge/index-snapshots —— 列出索引快照
 */
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { buildWorkspaceContext, ForbiddenError } from "@/lib/workspace"
import { getKnowledgeStore } from "@/lib/server/knowledge/route-shared"

export async function GET(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    const store = getKnowledgeStore(ctx.workspaceId)
    const snapshots = store.listIndexSnapshots(ctx.workspaceId)
    return successResponse({ snapshots: snapshots.map((s) => store.serializeIndexSnapshot(s)) })
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    logger.error("GET /api/knowledge/index-snapshots 失败", { error: error instanceof Error ? error.message : "未知错误" })
    return errorResponse("服务器内部错误")
  }
}
