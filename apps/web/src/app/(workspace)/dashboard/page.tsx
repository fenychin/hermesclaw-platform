import { getDashboardOverview } from "@orrix/agent-os/kernel";
import { prisma } from "@/lib/prisma";
import { auth } from "@/lib/auth";
import { expireStaleCheckpoints } from "@/lib/server/approval";
import DashboardClient from "./dashboard-client";
import type { DashboardData } from "./dashboard-client";
import { safeAuth } from "@/lib/server/auth-safe";

interface PageProps {
  searchParams: Promise<{ period?: string }>;
}

export default async function DashboardPage(props: PageProps) {
  const searchParams = await props.searchParams;
  const period = searchParams.period || "7d";

  // P2-1A 修复：移除硬编码 workspaceId: "default"，改用 auth() + workspaceMember 解析
  // default workspace 已退役：无会话/无成员关系时空字符串（findUnique 空查 → 客户端加载兜底）
  const session = await safeAuth();
  let workspaceId = "";
  if (session?.user?.id) {
    const member = await prisma.workspaceMember.findFirst({
      where: { userId: session.user.id },
      select: { workspaceId: true },
    });
    if (member) workspaceId = member.workspaceId;
  }

  let initialData: DashboardData | null = null;
  try {
    // 先检查 Workspace 是否存在，避免在空 DB 上执行大量聚合查询导致超时
    const ws = await prisma.workspace.findUnique({ where: { id: workspaceId } });
    if (ws) {
      const raw = await getDashboardOverview(
        { workspaceId, period },
        { prisma },
      );
      initialData = raw as DashboardData;
    }
  } catch {
    // 降级为客户端加载
  }

  // 服务端获取待审批计数：先清理过期，再查 pending 总数
  let pendingApprovalCount = 0;
  try {
    await expireStaleCheckpoints(workspaceId);
    pendingApprovalCount = await prisma.approvalCheckpoint.count({
      where: { workspaceId, decision: "pending" },
    });
  } catch {
    // 降级，计数为 0
  }

  return (
    <DashboardClient
      initialData={initialData}
      period={period}
      pendingApprovalCount={pendingApprovalCount}
    />
  );
}
