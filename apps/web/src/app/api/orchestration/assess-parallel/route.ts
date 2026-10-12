/**
 * [Hermes 层] POST /api/orchestration/assess-parallel
 * 前端在用户同时向多个 Agent 下发任务前调用此接口，
 * 获取 Hermes 的并行/串行建议，展示在智能体板块。
 * 域：Hermes Control Kernel - Orchestration Policy
 * 输入：{ tasks: Array<{ taskId, agentId, agentName, goal, riskLevel, automationLevel, dependsOn? }> }
 * 输出：{ parallelGroups, sequentialChains, advice, hasHighRiskConflict }
 */
import { withRBAC } from "@/lib/server/api-handler";
import type { WorkspaceContext } from "@/lib/workspace";
import { assessParallelizability } from "@/lib/server/orchestrator";

export const POST = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  const body = await request.json().catch(() => ({ tasks: [] }));
  const tasks = Array.isArray(body.tasks) ? body.tasks : [];

  if (tasks.length === 0) {
    return Response.json({
      success: true,
      data: {
        parallelGroups: [],
        sequentialChains: [],
        advice: "ℹ️ 未传入任务列表。",
        hasHighRiskConflict: false,
      },
    });
  }

  const result = assessParallelizability(tasks);

  return Response.json({ success: true, data: result });
}, "MEMBER");
