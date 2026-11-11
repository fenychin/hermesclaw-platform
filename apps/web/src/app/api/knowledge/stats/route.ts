/**
 * GET /api/knowledge/stats —— 知识中心统计聚合（P3 图表化看板数据源）
 *
 * 只读聚合：资产分布（kind/status/sensitivity/domain）+ 14 天入库/查询趋势 +
 * 索引覆盖率 + 向量路可用状态（pgvector 探测降级事实，供前端如实展示）。
 */
import { successResponse, errorResponse } from "@/lib/api-utils"
import { buildWorkspaceContext, ForbiddenError, UnauthorizedError } from "@/lib/workspace"
import { logger } from "@/lib/logger"
import { getKnowledgeStore, ensureKnowledgeRestored } from "@/lib/server/knowledge/route-shared"
import { REAL_EMBEDDING_MODEL_VERSION } from "@/lib/server/knowledge/embedding-provider"

export async function GET(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    const store = getKnowledgeStore(ctx.workspaceId)
    await ensureKnowledgeRestored(ctx.workspaceId)

    const stats = store.getStats(ctx.workspaceId)
    const vectorStore = store.getVectorStore()
    const vectorAvailable = vectorStore ? await vectorStore.isAvailable() : false

    return successResponse({
      ...stats,
      vector: {
        available: vectorAvailable,
        modelVersion: REAL_EMBEDDING_MODEL_VERSION,
      },
    })
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    if (error instanceof UnauthorizedError) return errorResponse(error.message, 401)
    logger.error("GET /api/knowledge/stats 失败", { error: error instanceof Error ? error.message : "未知错误" })
    return errorResponse("服务器内部错误")
  }
}
