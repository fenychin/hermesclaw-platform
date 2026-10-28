/**
 * DELETE /api/knowledge/domains/[domainId] —— 弃用知识域（软治理，P4）
 */
import { successResponse, errorResponse } from "@/lib/api-utils"
import { buildWorkspaceContext, requireWritable, ForbiddenError, UnauthorizedError } from "@/lib/workspace"
import { actorFromSession } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import { deprecateDomain } from "@/lib/server/knowledge/domain-service"

type RouteCtx = { params: Promise<{ domainId: string }> }

export async function DELETE(request: Request, routeCtx: RouteCtx) {
  try {
    const ctx = await buildWorkspaceContext(request)
    requireWritable(ctx.role)
    const actor = await actorFromSession()
    const { domainId } = await routeCtx.params
    try {
      const domain = await deprecateDomain(ctx.workspaceId, domainId, actor)
      return successResponse({ domain })
    } catch (e) {
      const msg = e instanceof Error ? e.message : "弃用失败"
      const status = msg.includes("不存在") ? 404 : 400
      return errorResponse(msg, status)
    }
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    if (error instanceof UnauthorizedError) return errorResponse(error.message, 401)
    logger.error("DELETE /api/knowledge/domains/[domainId] 失败", { error: error instanceof Error ? error.message : "未知错误" })
    return errorResponse("服务器内部错误")
  }
}
