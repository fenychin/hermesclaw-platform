/**
 * GET /api/agents/[id]/harness — Harness 快照列表
 *
 * 返回该 Agent 关联的 HarnessSnapshot 数组，供详情页 Harness Tab 渲染版本时间线。
 * 每条快照包含 id、snapshotId、status、snapshotType、createdAt、createdBy 等字段。
 *
 * D1 修复（2026-07-20）：将内联查询逻辑提取到 listAgentHarnessSnapshots 共享服务，
 * 供 /api/agents/[id]/harness 和 /api/brain/agents/[id]/harness 复用。
 */
import { prisma } from "@/lib/prisma";
import { withRBAC, type RouteContext } from "@/lib/server/api-handler";
import type { WorkspaceContext } from "@/lib/workspace";
import { ApiResponse } from "@/lib/server/api-response";
import { listAgentHarnessSnapshots } from "@/lib/server/agent-harness-service";
import { logger } from "@/lib/logger";

export const GET = withRBAC(
  async (
    _req: Request,
    ctx: WorkspaceContext,
    routeCtx: RouteContext<{ id: string }>,
  ) => {
    try {
      const { id: agentId } = await routeCtx.params;

      // 验证 Agent 存在
      const agent = await prisma.agent.findUnique({
        where: { id: agentId, workspaceId: ctx.workspaceId },
        select: { id: true },
      });
      if (!agent) {
        return ApiResponse.error("智能体不存在", 404);
      }

      const snapshots = await listAgentHarnessSnapshots(ctx.workspaceId, agentId);
      return ApiResponse.ok({ snapshots });
    } catch (error) {
      logger.error("GET /api/agents/[id]/harness: 失败", {
        error: error instanceof Error ? error.message : "未知错误",
      });
      return ApiResponse.error("加载 Harness 快照失败", 500);
    }
  },
  "VIEWER",
);
