/**
 * /api/brain/agents/[id]/governance — 智慧大脑 · 治理状态管道（§8.2 三域 Store 隔离薄门卫）
 *
 * D1 修复（2026-07-20）：
 *   /brain/agents/[id] 子页面的治理查询必须通过 /api/brain/* 管道。
 *   本路由作为薄门卫，强制 RBAC + workspaceId 注入，复用 getAgentGovernanceBundle 服务。
 */
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { ApiResponse } from "@/lib/server/api-response"
import { getAgentGovernanceBundle } from "@/lib/server/agent-governance-service"
import { logger } from "@/lib/logger"

export const GET = withRBAC(
  async (
    _req: Request,
    ctx: WorkspaceContext,
    routeCtx: RouteContext<{ id: string }>,
  ) => {
    try {
      const { id: agentId } = await routeCtx.params

      const governance = await getAgentGovernanceBundle(ctx.workspaceId, agentId)
      return ApiResponse.ok({ governance })
    } catch (error) {
      if (error instanceof Error && error.message === "智能体不存在") {
        return ApiResponse.error("智能体不存在", 404)
      }
      logger.error("GET /api/brain/agents/[id]/governance: 失败", {
        error: error instanceof Error ? error.message : "未知错误",
      })
      return ApiResponse.error("加载治理状态失败", 500)
    }
  },
  "VIEWER",
)
