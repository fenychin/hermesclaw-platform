import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import InviteCampaignsClient from "./page-client";
import { safeAuth } from "@/lib/server/auth-safe";

/**
 * 受控邀约 Campaign 列表页（Stage 1 P1）
 *
 * 显示所有 InviteCampaign 列表，按状态筛选，含 scenario 解析状态、邮件
 * 投递指标、Onboarding 进度等汇总。
 *
 * 鉴权：全局管理员（User.role === "admin"）
 * —— 邀约管理是全局管理员功能，不能使用 per-workspace 角色判定，
 *    否则普通邀约用户在其独立 workspace 中的 OWNER 角色会误放行。
 *    （安全漏洞修复：2026-08-10）
 */
export default async function InviteCampaignsPage() {
  const session = await safeAuth();
  if (!session?.user?.id) {
    redirect("/login");
  }

  // 全局管理员判定：User.role 是全局角色标记（默认 "member"，管理员 "admin"）
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { role: true },
  });

  if (user?.role !== "admin") {
    // 非全局管理员重定向到测试中心
    redirect("/invite-onboarding");
  }

  return <InviteCampaignsClient />;
}
