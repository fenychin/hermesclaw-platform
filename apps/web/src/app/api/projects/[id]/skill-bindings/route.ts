import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { findProjectOrThrow } from "@/lib/server/project-helpers"
import type { WorkspaceContext } from "@/lib/workspace"
import {
  getProjectContext,
  addProjectSkillBinding,
  removeProjectSkillBinding,
} from "@/lib/server/project-context-service"

export const GET = withRBAC<RouteContext<{ id: string }>>(async (_req, ctx, routeCtx) => {
  try {
    const { id: projectId } = await routeCtx.params
    const project = await findProjectOrThrow(projectId, ctx)
    if (project instanceof Response) return project
    const data = await getProjectContext(projectId, ctx.workspaceId)
    return successResponse({ skills: data.skills })
  } catch (e) {
    logger.error("GET /api/projects/[id]/skill-bindings: 失败", e as any)
    return errorResponse("服务器内部错误")
  }
}, "VIEWER")

export const POST = withRBAC<RouteContext<{ id: string }>>(async (req, ctx, routeCtx) => {
  try {
    const { id: projectId } = await routeCtx.params
    const project = await findProjectOrThrow(projectId, ctx)
    if (project instanceof Response) return project
    const body = await req.json()
    if (!body.skillId) return errorResponse("skillId 为必填字段")
    const binding = await addProjectSkillBinding(projectId, ctx.workspaceId, body.skillId)
    return successResponse(binding, 201)
  } catch (e) {
    logger.error("POST /api/projects/[id]/skill-bindings: 失败", e as any)
    return errorResponse(e instanceof Error ? e.message : "服务器内部错误")
  }
}, "MEMBER")

export const DELETE = withRBAC<RouteContext<{ id: string }>>(async (req, ctx, routeCtx) => {
  try {
    const { id: projectId } = await routeCtx.params
    const project = await findProjectOrThrow(projectId, ctx)
    if (project instanceof Response) return project
    const { searchParams } = new URL(req.url)
    const bindingId = searchParams.get("bindingId")
    if (!bindingId) return errorResponse("bindingId 为必填参数")
    await removeProjectSkillBinding(bindingId, projectId, ctx.workspaceId)
    return successResponse({ ok: true })
  } catch (e) {
    logger.error("DELETE /api/projects/[id]/skill-bindings: 失败", e as any)
    return errorResponse("服务器内部错误")
  }
}, "MEMBER")
