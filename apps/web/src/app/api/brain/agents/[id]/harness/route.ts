/**
 * /api/brain/agents/[id]/harness — 智慧大脑 · Harness 快照管道（§8.2 三域 Store 隔离薄门卫）
 *
 * D1 修复（2026-07-20）：
 *   /brain/agents/[id] 子页面的 Harness 查询必须通过 /api/brain/* 管道。
 *   本路由作为薄门卫，强制 RBAC + workspaceId 注入，复用 listAgentHarnessSnapshots 服务。
 */
import { prisma } from "@/lib/prisma"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { ApiResponse } from "@/lib/server/api-response"
import { listAgentHarnessSnapshots } from "@/lib/server/agent-harness-service"
import { logger } from "@/lib/logger"

export const GET = withRBAC(
  async (
    _req: Request,
    ctx: WorkspaceContext,
    routeCtx: RouteContext<{ id: string }>,
  ) => {
    try {
      const { id: agentId } = await routeCtx.params

      const agent = await prisma.agent.findUnique({
        where: { id: agentId, workspaceId: ctx.workspaceId },
        select: { id: true },
      })
      if (!agent) {
        return ApiResponse.error("智能体不存在", 404)
      }

      const snapshots = await listAgentHarnessSnapshots(ctx.workspaceId, agentId)
      return ApiResponse.ok({ snapshots })
    } catch (error) {
      logger.error("GET /api/brain/agents/[id]/harness: 失败", {
        error: error instanceof Error ? error.message : "未知错误",
      })
      return ApiResponse.error("加载 Harness 快照失败", 500)
    }
  },
  "VIEWER",
)
