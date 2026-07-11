import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import InviteCampaignsClient from "./page-client";

/**
 * 受控邀约 Campaign 列表页（Stage 1 P1）
 *
 * 显示所有 InviteCampaign 列表，按状态筛选，含 scenario 解析状态、邮件
 * 投递指标、Onboarding 进度等汇总。
 *
 * 鉴权：ADMIN+（页面层 RBAC 守卫，API 层同样要求 ADMIN）
 * —— MEMBER/VIEWER 不允许访问此页面，重定向到 /invite-onboarding
 */
export default async function InviteCampaignsPage() {
  const session = await auth();
  if (!session?.user?.id) {
    redirect("/login");
  }

  // 查询用户在任意 workspace 中的最高角色
  const membership = await prisma.workspaceMember.findFirst({
    where: { userId: session.user.id },
    select: { role: true },
    orderBy: { role: "asc" }, // OWNER < ADMIN < MEMBER < VIEWER 字母序，OWNER 最前
  });

  const role = membership?.role ?? "VIEWER";
  if (role !== "ADMIN" && role !== "OWNER") {
    // 非 ADMIN/OWNER 重定向到测试中心
    redirect("/invite-onboarding");
  }

  return <InviteCampaignsClient />;
}
