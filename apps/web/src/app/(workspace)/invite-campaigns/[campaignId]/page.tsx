import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import CampaignDetailClient from "./page-client";
import { safeAuth } from "@/lib/server/auth-safe";

/**
 * Campaign Detail 页面（Stage 1 P1）
 *
 * 受控邀约测试 Campaign 详情：
 *   - 顶部：状态、BudgetPolicy、过期时间
 *   - Scenario 面板：ScenarioPack 解析状态、workflow/skill/agent 依赖
 *   - 邮件投递面板：PENDING/COMPLETED/FAILED/CANCELLED 状态 + receipt
 *   - Onboarding 进度：绑定 → WorkflowRun 状态
 *   - 审计 Trace：完整 AuditLog timeline
 *
 * 鉴权：全局管理员（User.role === "admin"）
 * —— 修复（2026-08-10）：详情页原先无任何服务端 RBAC，任何登录用户
 *    知道 campaignId 即可访问。与列表页保持一致，使用全局角色判定。
 */
export default async function CampaignDetailPage({
  params,
}: {
  params: Promise<{ campaignId: string }>;
}) {
  const session = await safeAuth();
  if (!session?.user?.id) {
    redirect("/login");
  }

  // 全局管理员判定（与列表页一致，防止普通邀约用户用独立 workspace OWNER 角色绕过）
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { role: true },
  });

  if (user?.role !== "admin") {
    redirect("/invite-onboarding");
  }

  const { campaignId } = await params;
  return <CampaignDetailClient campaignId={campaignId} />;
}