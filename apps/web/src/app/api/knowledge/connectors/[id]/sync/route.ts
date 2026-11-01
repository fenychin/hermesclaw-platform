/**
 * POST /api/knowledge/connectors/[id]/sync —— 从连接器同步外部文档
 *
 * 同步由 Hermes 创建 TaskEnvelope，OpenClaw 执行连接器拉取，
 * 每个外部文件生成 KnowledgeAssetVersion，产生 ExecutionEvent + ActionReceipt。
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
    const connectors = store.listConnectors(ctx.workspaceId)
    const binding = connectors.find((c) => c.connectorId === id)
    if (!binding) {
      return errorResponse("连接器绑定不存在或无权访问", 404)
    }

    const documents = Array.isArray(body.documents)
      ? (body.documents as Array<{ title: string; content: string; mimeType?: string; kind?: string }>)
      : []

    const result = await store.syncFromConnector(
      binding,
      {
        taskId: typeof body.taskId === "string" ? body.taskId : `kb5-sync-${Date.now()}`,
        workflowRunId: typeof body.workflowRunId === "string" ? body.workflowRunId : "kb5-sync",
        tenantId: ctx.workspaceId,
        actorId: actor,
        auditTraceId: typeof body.auditTraceId === "string" ? body.auditTraceId : `trace-sync-${id}`,
      },
      documents,
    )

    return successResponse(result)
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    if (error instanceof UnauthorizedError) return errorResponse(error.message, 401)
    logger.error("POST /api/knowledge/connectors/[id]/sync 失败", { error: error instanceof Error ? error.message : "未知错误" })
    return errorResponse("服务器内部错误")
  }
}
