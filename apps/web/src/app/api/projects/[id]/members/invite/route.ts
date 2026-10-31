/**
 * POST /api/projects/[id]/members/invite — 邮箱邀请新成员加入项目
 * （简化版「建号即入项目」：账号不存在则创建（随机初始密码一次性返回，首登强制改密）
 *   并同步加入工作空间与项目；权限同成员管理 = 项目群主（workspace ADMIN/OWNER 豁免））
 */
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { resolveProjectAccess } from "@/lib/server/project-access"
import {
  inviteProjectMemberByEmail,
  InviteProjectMemberSchema,
  ProjectMemberServiceError,
} from "@/lib/server/project-member-service"
import { validateBody } from "@/lib/server/validators"
import { actorFromSession } from "@/lib/server/audit"

export const POST = withRBAC<RouteContext<{ id: string }>>(async (req, ctx, routeCtx) => {
  try {
    const { id: projectId } = await routeCtx.params
    const access = await resolveProjectAccess(ctx, projectId)
    if (!access.ok) return errorResponse(access.message, access.status)
    if (access.projectRole !== null && access.projectRole !== "OWNER") {
      return errorResponse("项目权限不足（仅群主可邀请成员）", 403)
    }
    const parsed = validateBody(await req.json(), InviteProjectMemberSchema)
    if (parsed instanceof Response) return parsed
    const actor = await actorFromSession()
    // 传入邀请人工作空间角色：ADMIN/OWNER 邀请时自动授权既有账号加入工作空间（W2d 死胡同修复）
    const result = await inviteProjectMemberByEmail(projectId, ctx.workspaceId, parsed, actor, ctx.role)
    return successResponse(result, 201)
  } catch (e) {
    if (e instanceof ProjectMemberServiceError) return errorResponse(e.message, e.httpStatus)
    logger.error("POST /api/projects/[id]/members/invite: 失败", { error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}, "MEMBER")
