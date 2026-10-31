/**
 * POST /api/knowledge/connectors —— 注册知识连接器绑定
 */
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { buildWorkspaceContext, requireWritable, ForbiddenError, UnauthorizedError } from "@/lib/workspace"
import { getKnowledgeStore } from "@/lib/server/knowledge/route-shared"

export async function POST(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    requireWritable(ctx.role)
    const body = (await request.json()) as Record<string, unknown>

    const store = getKnowledgeStore(ctx.workspaceId)
    const binding = store.registerConnector({
      connectorId: typeof body.connectorId === "string" ? body.connectorId : `conn-${Date.now()}`,
      sourceType: typeof body.sourceType === "string" ? body.sourceType : "generic",
      sourceRef: typeof body.sourceRef === "string" ? body.sourceRef : "",
      tenantId: ctx.workspaceId,
      aclPolicyRef: typeof body.aclPolicyRef === "string" ? body.aclPolicyRef : "default-acl",
      syncMode: (body.syncMode as "manual") ?? "manual",
      createdAt: new Date().toISOString(),
    })

    return successResponse({ binding }, 201)
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    if (error instanceof UnauthorizedError) return errorResponse(error.message, 401)
    logger.error("POST /api/knowledge/connectors 失败", { error: error instanceof Error ? error.message : "未知错误" })
    return errorResponse("服务器内部错误")
  }
}
