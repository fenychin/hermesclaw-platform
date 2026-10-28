/**
 * POST /api/knowledge/query —— 知识查询（ACL 过滤 → 混合检索 → 证据回执）
 *
 * 只做认知型检索，不触发外部写动作。返回 KnowledgeAnswerWithEvidence。
 */
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { buildWorkspaceContext, ForbiddenError, UnauthorizedError } from "@/lib/workspace"
import { actorFromSession } from "@/lib/server/audit"
import { getKnowledgeStore, ensureKnowledgeRestored } from "@/lib/server/knowledge/route-shared"

export async function POST(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    const actor = await actorFromSession()

    const body = (await request.json()) as Record<string, unknown>
    const query = typeof body.query === "string" ? body.query : ""
    if (!query.trim()) {
      return errorResponse("查询内容不能为空", 400)
    }

    const store = getKnowledgeStore(ctx.workspaceId)
    await ensureKnowledgeRestored(ctx.workspaceId)
    const workflowRunId = typeof body.workflowRunId === "string" ? body.workflowRunId : "kb1-query"
    const taskId = typeof body.taskId === "string" ? body.taskId : `kb1-query-${Date.now()}`
    const auditTraceId = typeof body.auditTraceId === "string" ? body.auditTraceId : `trace-${taskId}`

    const result = await store.query(
      {
        taskId,
        workflowRunId,
        tenantId: ctx.workspaceId,
        actor: { type: "user", id: actor, roles: [String(ctx.role)] },
        auditTraceId,
        policySnapshotId: typeof body.policySnapshotId === "string" ? body.policySnapshotId : "kb1-default-policy",
        query,
        purpose: (body.purpose as "answer") ?? "answer",
        retrievalMode: (body.retrievalMode as "hybrid") ?? "hybrid",
        evidenceRequirement: {
          minCitations: typeof body.minCitations === "number" ? body.minCitations : 1,
          freshnessPolicy: "prefer_latest",
          allowUnverifiedSources: false,
        },
        governance: {
          riskLevel: (body.riskLevel as "low") ?? "low",
          approvalStatus: "not_required",
        },
      },
      { workflowRunId },
    )

    return successResponse(store.toAnswerWithEvidence(result))
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    if (error instanceof UnauthorizedError) return errorResponse(error.message, 401)
    logger.error("POST /api/knowledge/query 失败", { error: error instanceof Error ? error.message : "未知错误" })
    return errorResponse("服务器内部错误")
  }
}
