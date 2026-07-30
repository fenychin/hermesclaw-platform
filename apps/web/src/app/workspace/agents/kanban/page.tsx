import { prisma } from "@/lib/prisma";
import { auth } from "@/lib/auth";
import KanbanPageClient from "./page-client";

export interface OrchestrationSessionItem {
  sessionId: string;
  status: string;
  goal: string;
  mode: string;
  agentCount: number;
  taskCount: number;
  createdAt: string;
}

export default async function KanbanPage() {
  // workspace/layout.tsx 已保证用户登录并拥有 workspaceMember；
  // 此处再次校验以防御性避免 layout 之外的直接访问（如并行路由边缘场景）。
  // 未登录或无 member 时返回空列表，不再使用 "default" 兜底（避免跨工作区数据泄露）。
  const session = await auth();
  let workspaceId: string | null = null;
  if (session?.user?.id) {
    const member = await prisma.workspaceMember.findFirst({
      where: { userId: session.user.id },
      select: { workspaceId: true },
    });
    workspaceId = member?.workspaceId ?? null;
  }

  let sessions: OrchestrationSessionItem[] = [];

  if (workspaceId) {
    try {
      const rows = await prisma.orchestrationSession.findMany({
        where: { workspaceId },
        orderBy: { createdAt: "desc" },
        take: 20,
        select: {
          sessionId: true,
          status: true,
          goal: true,
          mode: true,
          subAgentIds: true,
          createdAt: true,
        },
      });

      // 并行获取每个 session 的 task 数量
      const sessionIds = rows.map((r) => r.sessionId);
      const taskCounts = await prisma.subAgentTask.groupBy({
        by: ["sessionId"],
        where: { sessionId: { in: sessionIds }, workspaceId },
        _count: { id: true },
      });
      const taskCountMap = new Map(taskCounts.map((t) => [t.sessionId, t._count.id]));

      sessions = rows.map((r) => {
        let agentCount = 0;
        try {
          agentCount = JSON.parse(r.subAgentIds).length;
        } catch (e) {
          // subAgentIds 异常时记录告警，agentCount 保持 0
          console.warn("[kanban] 解析 subAgentIds 失败", { sessionId: r.sessionId, error: e });
        }
        return {
          sessionId: r.sessionId,
          status: r.status,
          goal: r.goal,
          mode: r.mode,
          agentCount,
          taskCount: taskCountMap.get(r.sessionId) ?? 0,
          createdAt: r.createdAt.toISOString(),
        };
      });
    } catch (e) {
      // 数据库异常时降级为空列表，但记录错误便于排查
      console.error("[kanban] 加载编排会话列表失败", { workspaceId, error: e });
    }
  }

  return <KanbanPageClient sessions={sessions} />;
}