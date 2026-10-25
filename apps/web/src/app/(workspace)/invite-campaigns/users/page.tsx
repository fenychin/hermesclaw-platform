import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import InviteUsersOverviewClient from "./page-client";
import { safeAuth } from "@/lib/server/auth-safe";

/**
 * 受邀用户总览页（2026-10-25，阶段三）
 *
 * 跨全部邀约活动（含已归档）平铺受邀账号 + 注册账号状态，供管理员总计分析。
 *
 * 鉴权：全局管理员（User.role === "admin"）—— 与 /invite-campaigns 列表页一致。
 */
export default async function InviteUsersOverviewPage() {
  const session = await safeAuth();
  if (!session?.user?.id) {
    redirect("/login");
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { role: true },
  });

  if (user?.role !== "admin") {
    redirect("/invite-onboarding");
  }

  return <InviteUsersOverviewClient />;
}
