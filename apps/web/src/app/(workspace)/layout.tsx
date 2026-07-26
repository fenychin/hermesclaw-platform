import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import type { ReactNode } from "react";
import { AppShell } from "@/components/layout/app-shell";
import { WorkspaceOverlays } from "@/components/layout/workspace-overlays";
import { Toaster } from "@/components/ui/sonner";

/**
 * 工作台路由组布局：所有一级模块共享左侧导航外壳
 * —— 新增服务端 Onboarding 路由守卫：已登录但无工作区绑定关系的用户强制重定向
 * —— 严格校验 session.user.id 类型，避免 Prisma WhereUniqueInput 校验失败抛错
 */
export default async function WorkspaceLayout({
  children,
}: {
  children: ReactNode;
}) {
  // 1. 检查 Session，且 user.id 必须是非空字符串（防止 NextAuth session 回调返回 null
  //    后 auth() 仍返回不完整 session 对象，导致 Prisma findUnique where.id=undefined 抛错）
  const session = await auth();
  const userId = session?.user?.id;
  if (typeof userId !== "string" || userId.length === 0) {
    redirect("/login");
  }

  // 2. 检查用户是否仍然存在（数据库重建后旧 JWT 里的 userId 可能已失效）
  //    同时兜底任何 Prisma 异常（连接断开、列缺失等），避免 500 错误直接暴露
  let user: { id: string } | null = null;
  try {
    user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
  } catch {
    // 数据库不可用或 schema 不一致：强制重新登录，让用户看到登录页而非 500
    redirect("/login");
  }
  if (!user) {
    // 用户已不存在（数据库重建场景），强制重新登录以刷新 JWT
    redirect("/login");
  }

  // 3. 检查是否完成 Onboarding（是否有关联工作空间）
  let member: { workspaceId: string } | null = null;
  try {
    member = await prisma.workspaceMember.findFirst({
      where: { userId },
      select: { workspaceId: true },
    });
  } catch {
    redirect("/login");
  }

  if (!member) {
    redirect("/onboarding");
  }

  return (
    <AppShell workspaceId={member.workspaceId}>
      {children}
      <WorkspaceOverlays />
      <Toaster richColors closeButton position="bottom-right" />
    </AppShell>
  );
}
