/**
 * GET /api/agents/[id]/governance — Agent 治理状态聚合
 *
 * 三域归属：Hermes 控制核 — AgentPolicy + HarnessBundle 治理快照
 *
 * 返回单个 Agent 的完整治理视图：
 *   - agent 基础信息
 *   - harnessStatus / riskLevel（从最新 HarnessProposal 派生）
 *   - latestSnapshot（复用 getLatestSnapshot）
 *   - activeCanary（灰度进行中时返回进度）
 *   - recentProposals[0..3]
 *   - recentAuditLogs[0..3]
 *   - bindings 摘要
 *
 * D1 修复（2026-07-20）：将内联聚合逻辑提取到 getAgentGovernanceBundle 共享服务，
 * 供 /api/agents/[id]/governance 和 /api/brain/agents/[id]/governance 复用。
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
      logger.error("GET /api/agents/[id]/governance: 失败", {
        error: error instanceof Error ? error.message : "未知错误",
      })
      return ApiResponse.error("加载治理状态失败", 500)
    }
  },
  "VIEWER",
)
