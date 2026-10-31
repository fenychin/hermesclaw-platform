/**
 * POST /api/knowledge/index-snapshots/[id]/promote —— 发布候选快照为 active
 *
 * 必须绑定 evaluationReportId（评估通过）与 approvalId（审批）。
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
    const body = (await request.json()) as Record<string, unknown>

    const store = getKnowledgeStore(ctx.workspaceId)
    const snapshot = await store.promote(id, {
      tenantId: ctx.workspaceId,
      actorId: actor,
      workflowRunId: typeof body.workflowRunId === "string" ? body.workflowRunId : "kb5-promote",
      auditTraceId: typeof body.auditTraceId === "string" ? body.auditTraceId : `trace-promote-${id}`,
      taskId: typeof body.taskId === "string" ? body.taskId : `kb5-promote-${id}`,
      evaluationReportId: typeof body.evaluationReportId === "string" ? body.evaluationReportId : "",
      approvalId: typeof body.approvalId === "string" ? body.approvalId : "",
    })

    return successResponse({ snapshot: store.serializeIndexSnapshot(snapshot) })
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    if (error instanceof UnauthorizedError) return errorResponse(error.message, 401)
    logger.error("POST /api/knowledge/index-snapshots/[id]/promote 失败", { error: error instanceof Error ? error.message : "未知错误" })
    return errorResponse(error instanceof Error ? error.message : "服务器内部错误", 400)
  }
}
