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
  // P2-1A 修复：移除硬编码 workspaceId: "default"，改用 auth() + workspaceMember 解析
  const session = await auth();
  let workspaceId = "default";
  if (session?.user?.id) {
    const member = await prisma.workspaceMember.findFirst({
      where: { userId: session.user.id },
      select: { workspaceId: true },
    });
    if (member) workspaceId = member.workspaceId;
  }

  let sessions: OrchestrationSessionItem[] = [];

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
      } catch {}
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
  } catch {
    // 降级：空列表
  }

  return <KanbanPageClient sessions={sessions} />;
}