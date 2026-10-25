import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { findProjectOrThrow } from "@/lib/server/project-helpers"
import type { WorkspaceContext } from "@/lib/workspace"
import {
  getProjectContext,
  addProjectFile,
  removeProjectFile,
} from "@/lib/server/project-context-service"

export const GET = withRBAC<RouteContext<{ id: string }>>(async (_req, ctx, routeCtx) => {
  try {
    const { id: projectId } = await routeCtx.params
    const project = await findProjectOrThrow(projectId, ctx)
    if (project instanceof Response) return project
    const data = await getProjectContext(projectId, ctx.workspaceId)
    return successResponse({ files: data.files })
  } catch (e) {
    logger.error("GET /api/projects/[id]/files: 失败", {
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
    const { id: fileId, name, type, mimeType, size, url } = body
    if (!name || !type || !size || !url) {
      return errorResponse("name / type / size / url 为必填字段")
    }
    const file = await addProjectFile(projectId, ctx.workspaceId, {
      id: fileId,
      name,
      type,
      mimeType: mimeType ?? "application/octet-stream",
      size: Number(size),
      url,
    })
    return successResponse(file, 201)
  } catch (e) {
    logger.error("POST /api/projects/[id]/files: 失败", {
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
    const fileId = searchParams.get("fileId")
    if (!fileId) return errorResponse("fileId 为必填参数")
    await removeProjectFile(fileId, projectId, ctx.workspaceId)
    return successResponse({ ok: true })
  } catch (e) {
    logger.error("DELETE /api/projects/[id]/files: 失败", {
      error: e instanceof Error ? e.message : String(e),
    })
    return errorResponse("服务器内部错误")
  }
}, "MEMBER")
