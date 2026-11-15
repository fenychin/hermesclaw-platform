/**
 * POST /api/knowledge/datasets —— 注册金标数据集
 * GET /api/knowledge/datasets —— 列出金标数据集
 */
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { buildWorkspaceContext, requireWritable, ForbiddenError, UnauthorizedError } from "@/lib/workspace"
import { getKnowledgeStore } from "@/lib/server/knowledge/route-shared"

export async function GET(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    const store = getKnowledgeStore(ctx.workspaceId)
    return successResponse({ datasets: store.listGoldenDatasets() })
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    if (error instanceof UnauthorizedError) return errorResponse(error.message, 401)
    logger.error("GET /api/knowledge/datasets 失败", { error: error instanceof Error ? error.message : "未知错误" })
    return errorResponse("服务器内部错误")
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    requireWritable(ctx.role)
    const body = (await request.json()) as Record<string, unknown>

    const store = getKnowledgeStore(ctx.workspaceId)
    const dataset = store.registerGoldenDataset({
      datasetId: typeof body.datasetId === "string" ? body.datasetId : `ds-${Date.now()}`,
      version: typeof body.version === "string" ? body.version : "1.0.0",
      questions: Array.isArray(body.questions)
        ? (body.questions as Array<{ question: string; expectedEvidenceAssetVersionIds: string[]; riskTags: string[] }>)
        : [],
    })

    return successResponse({ dataset }, 201)
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    logger.error("POST /api/knowledge/datasets 失败", { error: error instanceof Error ? error.message : "未知错误" })
    return errorResponse("服务器内部错误")
  }
}
