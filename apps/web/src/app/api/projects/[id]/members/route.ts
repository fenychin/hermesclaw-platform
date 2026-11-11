/**
 * GET  /api/projects/[id]/members — 项目成员列表（项目成员可见）
 * POST /api/projects/[id]/members — 添加成员（项目群主；workspace ADMIN/OWNER 豁免）
 *
 * 2026-10-15 项目多用户协作（AGENTS.md §6.2.1 注册表随首个 PR 补登）：
 * 审计动作 AuditAction.PROJECT_MEMBER_ADDED 由 project-member-service 写入。
 */
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { resolveProjectAccess } from "@/lib/server/project-access"
import {
  listProjectMembers,
  addProjectMember,
  AddProjectMemberSchema,
  ProjectMemberServiceError,
} from "@/lib/server/project-member-service"
import { validateBody } from "@/lib/server/validators"
import { actorFromSession } from "@/lib/server/audit"

export const GET = withRBAC<RouteContext<{ id: string }>>(async (_req, ctx, routeCtx) => {
  try {
    const { id: projectId } = await routeCtx.params
    const access = await resolveProjectAccess(ctx, projectId)
    if (!access.ok) return errorResponse(access.message, access.status)
    const { items } = await listProjectMembers(projectId, ctx.workspaceId)
    // viewerRole：当前用户的项目角色；null（workspace 管理员豁免 / dev 兜底）按 OWNER 呈现
    return successResponse({ items, viewerRole: access.projectRole ?? "OWNER" })
  } catch (e) {
    logger.error("GET /api/projects/[id]/members: 失败", { error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}, "VIEWER")

export const POST = withRBAC<RouteContext<{ id: string }>>(async (req, ctx, routeCtx) => {
  try {
    const { id: projectId } = await routeCtx.params
    const access = await resolveProjectAccess(ctx, projectId)
    if (!access.ok) return errorResponse(access.message, access.status)
    if (access.projectRole !== null && access.projectRole !== "OWNER") {
      return errorResponse("项目权限不足（仅群主可管理成员）", 403)
    }
    const parsed = validateBody(await req.json(), AddProjectMemberSchema)
    if (parsed instanceof Response) return parsed
    const actor = await actorFromSession()
    const member = await addProjectMember(projectId, ctx.workspaceId, parsed, actor)
    return successResponse(member, 201)
  } catch (e) {
    if (e instanceof ProjectMemberServiceError) return errorResponse(e.message, e.httpStatus)
    logger.error("POST /api/projects/[id]/members: 失败", { error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}, "MEMBER")
