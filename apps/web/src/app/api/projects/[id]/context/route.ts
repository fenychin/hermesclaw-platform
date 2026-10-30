import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { findProjectOrThrow } from "@/lib/server/project-helpers"
import type { WorkspaceContext } from "@/lib/workspace"
import { getProjectContext, updateProjectInstruction } from "@/lib/server/project-context-service"

export const GET = withRBAC<RouteContext<{ id: string }>>(async (_req, ctx, routeCtx) => {
  try {
    const { id: projectId } = await routeCtx.params
    const project = await findProjectOrThrow(projectId, ctx)
    if (project instanceof Response) return project
    const data = await getProjectContext(projectId, ctx.workspaceId)
    return successResponse(data)
  } catch (e) {
    logger.error("GET /api/projects/[id]/context: 失败", { error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}, "VIEWER")

export const PATCH = withRBAC<RouteContext<{ id: string }>>(async (req, ctx, routeCtx) => {
  try {
    const { id: projectId } = await routeCtx.params
    const project = await findProjectOrThrow(projectId, ctx, "MEMBER")
    if (project instanceof Response) return project
    const body = await req.json()
    if (typeof body.content !== "string") return errorResponse("content 字段为必填字符串")
    const data = await updateProjectInstruction(projectId, ctx.workspaceId, body.content)
    return successResponse(data)
  } catch (e) {
    logger.error("PATCH /api/projects/[id]/context: 失败", { error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}, "MEMBER")
