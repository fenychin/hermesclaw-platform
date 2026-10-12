import { prisma } from "@/lib/prisma"
import { serializeConnector, successResponse, errorResponse } from "@/lib/api-utils"
import { ConnectorUpdateSchema, validateBody } from "@/lib/server/validators"
import { requireWritable } from "@/lib/workspace"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { patchConnector, deleteConnector, ConnectorMutationError } from "@/lib/server/connector-mutations"

function handleErr(e: unknown) {
  if (e instanceof ConnectorMutationError) return e.response ?? errorResponse(e.message, e.httpStatus)
  return errorResponse("服务器内部错误")
}

/**
 * GET /api/connectors/[id]
 *
 * P0-1 修复：
 *   - 改用 withRBAC("VIEWER") 强制 RBAC 门禁
 *   - 查询时同时按 workspaceId 过滤，防止跨工作空间读取泄露
 *   - 不存在或属于其他工作空间 → 统一返回 404（不泄露存在性）
 */
export const GET = withRBAC<RouteContext<{ id: string }>>(
  async (_request, ctx, routeCtx) => {
    try {
      const { id } = await routeCtx.params
      const connector = await prisma.connector.findFirst({
        where: { id, workspaceId: ctx.workspaceId },
      })
      if (!connector) return errorResponse("连接器不存在", 404)
      return successResponse({ connector: serializeConnector({ ...connector }) })
    } catch {
      return errorResponse("服务器内部错误")
    }
  },
  "VIEWER",
)

/**
 * PATCH /api/connectors/[id]
 *
 * P0-1 修复：改用 withRBAC("MEMBER") 统一门禁。
 * 工作空间隔离由 patchConnector 内部 findFirst({where:{id, workspaceId}}) 保证（P0-2）。
 */
export const PATCH = withRBAC<RouteContext<{ id: string }>>(
  async (request, ctx, routeCtx) => {
    try {
      const { id } = await routeCtx.params
      requireWritable(ctx.role)
      const parsed = validateBody(await request.json(), ConnectorUpdateSchema)
      if (parsed instanceof Response) return parsed
      return successResponse({
        connector: serializeConnector({ ...(await patchConnector(id, ctx.workspaceId, parsed)) }),
      })
    } catch (e) {
      return handleErr(e)
    }
  },
  "MEMBER",
)

/**
 * DELETE /api/connectors/[id]
 *
 * P0-1 修复：改用 withRBAC("MEMBER") 统一门禁。
 * 工作空间隔离由 deleteConnector 内部 findFirst({where:{id, workspaceId}}) 保证（P0-3）。
 */
export const DELETE = withRBAC<RouteContext<{ id: string }>>(
  async (request, ctx, routeCtx) => {
    try {
      const { id } = await routeCtx.params
      requireWritable(ctx.role)
      return successResponse(await deleteConnector(id, ctx.workspaceId, request))
    } catch (e) {
      return handleErr(e)
    }
  },
  "MEMBER",
)
