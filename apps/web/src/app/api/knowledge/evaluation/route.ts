/**
 * POST /api/knowledge/evaluation/run —— 运行评估（Golden Dataset 回归）
 * GET /api/knowledge/evaluation —— 列出评估报告
 */
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { buildWorkspaceContext, requireWritable, ForbiddenError, UnauthorizedError } from "@/lib/workspace"
import { actorFromSession } from "@/lib/server/audit"
import { getKnowledgeStore } from "@/lib/server/knowledge/route-shared"

export async function GET(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    const store = getKnowledgeStore(ctx.workspaceId)
    const reports = store.listEvaluationReports(ctx.workspaceId)
    return successResponse({ reports: reports.map((r) => store.serializeEvaluationReport(r)) })
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    if (error instanceof UnauthorizedError) return errorResponse(error.message, 401)
    logger.error("GET /api/knowledge/evaluation 失败", { error: error instanceof Error ? error.message : "未知错误" })
    return errorResponse("服务器内部错误")
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    requireWritable(ctx.role)
    const actor = await actorFromSession()
    const body = (await request.json()) as Record<string, unknown>

    const store = getKnowledgeStore(ctx.workspaceId)
    const report = await store.runEvaluation({
      taskId: typeof body.taskId === "string" ? body.taskId : `kb6-eval-${Date.now()}`,
      workflowRunId: typeof body.workflowRunId === "string" ? body.workflowRunId : "kb6-eval",
      tenantId: ctx.workspaceId,
      actorId: actor,
      auditTraceId: typeof body.auditTraceId === "string" ? body.auditTraceId : `trace-eval-${Date.now()}`,
      candidateIndexSnapshotId: typeof body.candidateIndexSnapshotId === "string" ? body.candidateIndexSnapshotId : "",
      baselineIndexSnapshotId: typeof body.baselineIndexSnapshotId === "string" ? body.baselineIndexSnapshotId : "",
      datasetId: typeof body.datasetId === "string" ? body.datasetId : "",
      policySnapshotId: typeof body.policySnapshotId === "string" ? body.policySnapshotId : "default-policy",
    })

    return successResponse({ report: store.serializeEvaluationReport(report) }, 201)
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    logger.error("POST /api/knowledge/evaluation/run 失败", { error: error instanceof Error ? error.message : "未知错误" })
    return errorResponse(error instanceof Error ? error.message : "服务器内部错误", 400)
  }
}
