/**
 * POST /api/projects/[id]/discussions/[sessionId]/conclude — 人工结束讨论（闸#10 熔断）
 * 权限：项目群主、讨论发起人或 workspace 管理员（服务层校验）。
 */
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { resolveProjectAccess } from "@/lib/server/project-access"
import { abortDiscussion, DiscussionServiceError } from "@/lib/server/project-discussion-service"

export const POST = withRBAC<RouteContext<{ id: string; sessionId: string }>>(async (_req, ctx, routeCtx) => {
  try {
    const { id: projectId, sessionId } = await routeCtx.params
    const access = await resolveProjectAccess(ctx, projectId)
    if (!access.ok) return errorResponse(access.message, access.status)
    const result = await abortDiscussion(projectId, ctx.workspaceId, sessionId, {
      userId: ctx.userId ?? "system",
      projectRole: access.projectRole,
    })
    return successResponse(result)
  } catch (e) {
    if (e instanceof DiscussionServiceError) return errorResponse(e.message, e.httpStatus)
    logger.error("POST /api/projects/[id]/discussions/[sessionId]/conclude: 失败", { error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}, "MEMBER")
