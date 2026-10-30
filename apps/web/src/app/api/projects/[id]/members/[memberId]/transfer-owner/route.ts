/**
 * POST /api/projects/[id]/members/[memberId]/transfer-owner — 项目负责人转移发起（W2d）
 *
 * 仅现任项目负责人（或 workspace 管理员豁免）可发起；生成 ApprovalCheckpoint
 * （triggerReason=project.owner.transfer）进入审批中心，公司管理员批准后由
 * decide 路由钩子执行角色互换。幂等：同一目标成员的待审批转移不重复创建。
 */
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { resolveProjectAccess } from "@/lib/server/project-access"
import {
  requestOwnerTransfer,
  ProjectOwnerTransferError,
} from "@/lib/server/project-owner-transfer"
import { logger } from "@/lib/logger"

export const POST = withRBAC<RouteContext<{ id: string; memberId: string }>>(async (_req, ctx, routeCtx) => {
  try {
    const { id: projectId, memberId } = await routeCtx.params
    const access = await resolveProjectAccess(ctx, projectId)
    if (!access.ok) return errorResponse(access.message, access.status)
    // 仅项目负责人可发起转移（管理员豁免）
    if (access.projectRole !== null && access.projectRole !== "OWNER") {
      return errorResponse("仅项目负责人可发起负责人转移", 403)
    }
    const result = await requestOwnerTransfer({
      projectId,
      workspaceId: ctx.workspaceId,
      targetMemberId: memberId,
      requestedBy: ctx.userId ?? "unknown",
    })
    return successResponse(result, 201)
  } catch (e) {
    if (e instanceof ProjectOwnerTransferError) return errorResponse(e.message, e.httpStatus)
    logger.error("POST transfer-owner: 失败", { error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}, "MEMBER")
