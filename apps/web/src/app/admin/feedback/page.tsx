import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import FeedbackAdminClient from "./page-client";
import { safeAuth } from "@/lib/server/auth-safe";

/**
 * 管理员·用户反馈查看页
 *
 * 查看所有用户提交的意见反馈，支持按状态/意图筛选。
 * RBAC：仅 ADMIN/OWNER 可访问，普通用户重定向到首页。
 */
export default async function FeedbackAdminPage() {
  const session = await safeAuth();
  if (!session?.user?.id) {
    redirect("/login");
  }

  const membership = await prisma.workspaceMember.findFirst({
    where: { userId: session.user.id },
    select: { role: true },
    orderBy: { role: "asc" },
  });

  const role = membership?.role ?? "VIEWER";
  if (role !== "ADMIN" && role !== "OWNER") {
    redirect("/");
  }

  return <FeedbackAdminClient />;
}
