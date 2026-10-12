/**
 * /api/brain/agents/[id]/logs — 智慧大脑 · 智能体日志管道（§8.2 三域 Store 隔离薄门卫）
 *
 * D1 修复（2026-07-20）：
 *   /brain/agents/[id] 子页面的日志查询必须通过 /api/brain/* 管道，不可直接 fetch /api/agents/[id]/logs。
 *
 *   - GET /api/brain/agents/[id]/logs → 最近 50 条 AgentLog（含 traceId，A3 修复）
 */
import { prisma } from "@/lib/prisma"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { logger } from "@/lib/logger"

export const GET = withRBAC(
  async (
    _req: Request,
    ctx: WorkspaceContext,
    routeCtx: RouteContext<{ id: string }>,
  ) => {
    try {
      const { id } = await routeCtx.params

      const agent = await prisma.agent.findUnique({
        where: { id, workspaceId: ctx.workspaceId },
        select: { id: true },
      })
      if (!agent) return errorResponse("智能体不存在", 404)

      // A3 修复同步：findMany 默认返回所有列含 traceId
      const logs = await prisma.agentLog.findMany({
        where: { agentId: id, workspaceId: ctx.workspaceId },
        orderBy: { createdAt: "desc" },
        take: 50,
      })
      return successResponse({ logs })
    } catch (error) {
      logger.error("GET /api/brain/agents/[id]/logs: 失败", {
        error: error instanceof Error ? error.message : "未知错误",
      })
      return errorResponse("服务器内部错误")
    }
  },
  "VIEWER",
)
