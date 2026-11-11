/**
 * PATCH  /api/projects/[id]/members/[memberId] — 变更项目角色（项目群主；workspace ADMIN/OWNER 豁免）
 * DELETE /api/projects/[id]/members/[memberId] — 移出成员（项目群主；workspace ADMIN/OWNER 豁免）
 *
 * 2026-10-15 项目多用户协作；保护规则见 project-member-service（唯一群主不可移出/降级）。
 */
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { assertProjectAccess } from "@/lib/server/project-access"
import {
  removeProjectMember,
  changeProjectMemberRole,
  UpdateProjectMemberSchema,
  ProjectMemberServiceError,
} from "@/lib/server/project-member-service"
import { validateBody } from "@/lib/server/validators"
import { actorFromSession } from "@/lib/server/audit"

export const PATCH = withRBAC<RouteContext<{ id: string; memberId: string }>>(async (req, ctx, routeCtx) => {
  try {
    const { id: projectId, memberId } = await routeCtx.params
    const access = await assertProjectAccess(ctx, projectId, "OWNER")
    if (access instanceof Response) return access
    const parsed = validateBody(await req.json(), UpdateProjectMemberSchema)
    if (parsed instanceof Response) return parsed
    const actor = await actorFromSession()
    return successResponse(await changeProjectMemberRole(projectId, ctx.workspaceId, memberId, parsed.role, actor))
  } catch (e) {
    if (e instanceof ProjectMemberServiceError) return errorResponse(e.message, e.httpStatus)
    logger.error("PATCH /api/projects/[id]/members/[memberId]: 失败", { error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}, "MEMBER")

export const DELETE = withRBAC<RouteContext<{ id: string; memberId: string }>>(async (_req, ctx, routeCtx) => {
  try {
    const { id: projectId, memberId } = await routeCtx.params
    const access = await assertProjectAccess(ctx, projectId, "OWNER")
    if (access instanceof Response) return access
    const actor = await actorFromSession()
    return successResponse(await removeProjectMember(projectId, ctx.workspaceId, memberId, actor))
  } catch (e) {
    if (e instanceof ProjectMemberServiceError) return errorResponse(e.message, e.httpStatus)
    logger.error("DELETE /api/projects/[id]/members/[memberId]: 失败", { error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}, "MEMBER")
