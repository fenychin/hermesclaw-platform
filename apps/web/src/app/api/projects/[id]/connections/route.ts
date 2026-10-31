import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { findProjectOrThrow } from "@/lib/server/project-helpers"
import type { WorkspaceContext } from "@/lib/workspace"
import {
  getProjectContext,
  addProjectConnector,
  removeProjectConnector,
} from "@/lib/server/project-context-service"

export const GET = withRBAC<RouteContext<{ id: string }>>(async (_req, ctx, routeCtx) => {
  try {
    const { id: projectId } = await routeCtx.params
    const project = await findProjectOrThrow(projectId, ctx)
    if (project instanceof Response) return project
    const data = await getProjectContext(projectId, ctx.workspaceId)
    return successResponse({ connections: data.connections })
  } catch (e) {
    logger.error("GET /api/projects/[id]/connections: 失败", {
      error: e instanceof Error ? e.message : String(e),
    })
    return errorResponse("服务器内部错误")
  }
}, "VIEWER")

export const POST = withRBAC<RouteContext<{ id: string }>>(async (req, ctx, routeCtx) => {
  try {
    const { id: projectId } = await routeCtx.params
    const project = await findProjectOrThrow(projectId, ctx, "MEMBER")
    if (project instanceof Response) return project
    const body = await req.json()
    if (!body.title || !body.url) return errorResponse("title / url 为必填字段")
    const connector = await addProjectConnector(projectId, ctx.workspaceId, {
      title: body.title,
      url: body.url,
      connectorId: body.connectorId,
    })
    return successResponse(connector, 201)
  } catch (e) {
    logger.error("POST /api/projects/[id]/connections: 失败", {
      error: e instanceof Error ? e.message : String(e),
    })
    return errorResponse("服务器内部错误")
  }
}, "MEMBER")

export const DELETE = withRBAC<RouteContext<{ id: string }>>(async (req, ctx, routeCtx) => {
  try {
    const { id: projectId } = await routeCtx.params
    const project = await findProjectOrThrow(projectId, ctx, "MEMBER")
    if (project instanceof Response) return project
    const { searchParams } = new URL(req.url)
    const connectorId = searchParams.get("connectorId")
    if (!connectorId) return errorResponse("connectorId 为必填参数")
    await removeProjectConnector(connectorId, projectId, ctx.workspaceId)
    return successResponse({ ok: true })
  } catch (e) {
    logger.error("DELETE /api/projects/[id]/connections: 失败", {
      error: e instanceof Error ? e.message : String(e),
    })
    return errorResponse("服务器内部错误")
  }
}, "MEMBER")
