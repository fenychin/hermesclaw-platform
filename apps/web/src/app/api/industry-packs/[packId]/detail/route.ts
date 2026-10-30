import { ApiResponse } from "@/lib/server/api-response"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import {
  PackConsoleNotFoundError,
  getPackConsoleDetail,
} from "@/lib/server/pack-console-service"
import type { WorkspaceContext } from "@/lib/workspace"

/** GET /api/industry-packs/[packId]/detail —— 通用包控制台数据（VIEWER） */
export const GET = withRBAC(
  async (_request: Request, ctx: WorkspaceContext, routeCtx: RouteContext<{ packId: string }>) => {
    try {
      const { packId } = await routeCtx.params
      const detail = await getPackConsoleDetail(packId, ctx.workspaceId)
      return ApiResponse.ok(detail)
    } catch (error) {
      if (error instanceof PackConsoleNotFoundError) {
        return ApiResponse.error(error.message, 404)
      }
      return ApiResponse.error(
        error instanceof Error ? error.message : "获取行业包控制台数据失败",
        500,
      )
    }
  },
  "VIEWER",
)
