/**
 * POST /api/knowledge/index-snapshots/[id]/rollback —— 回滚索引快照
 *
 * 回滚到上一个 active 快照，生成 AuditLog 与 Governance Proposal。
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
    const snapshot = await store.rollback(id, {
      tenantId: ctx.workspaceId,
      actorId: actor,
      workflowRunId: "kb5-rollback",
      auditTraceId: `trace-rollback-${id}`,
      taskId: `kb5-rollback-${id}`,
    })

    return successResponse({ snapshot: store.serializeIndexSnapshot(snapshot) })
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    if (error instanceof UnauthorizedError) return errorResponse(error.message, 401)
    logger.error("POST /api/knowledge/index-snapshots/[id]/rollback 失败", { error: error instanceof Error ? error.message : "未知错误" })
    return errorResponse(error instanceof Error ? error.message : "服务器内部错误", 400)
  }
}
