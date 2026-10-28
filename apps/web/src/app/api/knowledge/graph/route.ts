/**
 * GET /api/knowledge/graph —— 知识图谱数据（P3 视觉化）
 *
 * 节点 = 资产 + 业务域枢纽；边 = 归属（资产→域）+ 共被引（同 query 命中多资产）。
 * 只读；撤销资产不进入图谱；边上限 300 防爆渲染。
 */
import { successResponse, errorResponse } from "@/lib/api-utils"
import { buildWorkspaceContext, ForbiddenError, UnauthorizedError } from "@/lib/workspace"
import { logger } from "@/lib/logger"
import { getKnowledgeStore, ensureKnowledgeRestored } from "@/lib/server/knowledge/route-shared"

export async function GET(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    const store = getKnowledgeStore(ctx.workspaceId)
    await ensureKnowledgeRestored(ctx.workspaceId)

    const { nodes, edges } = store.getGraphData(ctx.workspaceId)
    return successResponse({ nodes, edges })
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    if (error instanceof UnauthorizedError) return errorResponse(error.message, 401)
    logger.error("GET /api/knowledge/graph 失败", { error: error instanceof Error ? error.message : "未知错误" })
    return errorResponse("服务器内部错误")
  }
}
