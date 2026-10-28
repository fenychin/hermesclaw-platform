/**
 * POST /api/knowledge/assets/[id]/index —— 构建索引快照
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
    const snapshot = await store.index(id, {
      tenantId: ctx.workspaceId,
      actorId: actor,
      workflowRunId: "kb1-index",
      auditTraceId: `trace-index-${id}`,
      taskId: `kb1-index-${id}`,
    })

    return successResponse({
      indexSnapshotId: snapshot.indexSnapshotId,
      status: snapshot.status,
      assetVersionIds: snapshot.assetVersionIds,
      embeddingModelVersion: snapshot.embeddingModelVersion,
      rankingPolicyVersion: snapshot.rankingPolicyVersion,
      builtAt: snapshot.builtAt,
    })
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    if (error instanceof UnauthorizedError) return errorResponse(error.message, 401)
    logger.error("POST /api/knowledge/assets/[id]/index 失败", { error: error instanceof Error ? error.message : "未知错误" })
    return errorResponse(error instanceof Error ? error.message : "服务器内部错误")
  }
}
