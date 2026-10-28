/**
 * GET /api/knowledge/brand —— 品牌设计系统视图（Brand System 只读数据源）
 *
 * 返回本租户品牌资产列表及每个资产版本的结构化派生（Token 树、组件、规则）。
 */
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { buildWorkspaceContext, ForbiddenError, UnauthorizedError } from "@/lib/workspace"
import { getKnowledgeStore } from "@/lib/server/knowledge/route-shared"

export async function GET(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    const store = getKnowledgeStore(ctx.workspaceId)
    const assets = store.listBrandAssets(ctx.workspaceId)
    const items = assets.map((a) => {
      const versionId = a.activeVersionId
      const derivatives = versionId ? store.listBrandDerivatives(versionId) : []
      return {
        ...store.serializeAsset(a),
        derivatives: derivatives.map((d) => store.serializeBrandDerivative(d)),
      }
    })
    return successResponse({ assets: items })
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    if (error instanceof UnauthorizedError) return errorResponse(error.message, 401)
    logger.error("GET /api/knowledge/brand 失败", { error: error instanceof Error ? error.message : "未知错误" })
    return errorResponse("服务器内部错误")
  }
}
