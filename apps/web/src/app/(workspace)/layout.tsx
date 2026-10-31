import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import type { ReactNode } from "react";
import { AppShell } from "@/components/layout/app-shell";
import { WorkspaceOverlays } from "@/components/layout/workspace-overlays";
import { Toaster } from "@/components/ui/sonner";
import { safeAuth } from "@/lib/server/auth-safe";
import { resolveHiddenNavRoutes } from "@/lib/server/restricted-page-access";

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
  const session = await safeAuth();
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
  // 2026-08-10 租户隔离修复：优先选择非 "default" 的独立 workspace。
  // 原实现 findFirst 无排序，DB 返回第一条（审批建号用户同时持有 default + ws-user-* 时，
  // 常选到 default），导致新用户被路由到共享 default workspace，看到管理员数据。
  // 显式排序：非 default 优先，其余按创建时间倒序（最近加入的 workspace 排前）。
  // 2026-08-27 偏好设置闭环：若用户在「偏好设置」中指定了默认工作空间（defaultWorkspaceId）
  // 且该工作区仍在其名下，则优先采用该工作区；否则回退到原有排序规则。
  let member: { workspaceId: string } | null = null;
  try {
    const [memberships, pref] = await Promise.all([
      prisma.workspaceMember.findMany({
        where: { userId },
        select: { workspaceId: true },
        orderBy: { createdAt: "desc" },
      }),
      prisma.userPreference.findUnique({
        where: { userId },
        select: { defaultWorkspaceId: true },
      }),
    ]);

    const defaultWsId = pref?.defaultWorkspaceId;
    member =
      (defaultWsId && memberships.some((m) => m.workspaceId === defaultWsId)
        ? { workspaceId: defaultWsId }
        : null) ?? memberships.find((m) => m.workspaceId !== "default")
      ?? memberships[0]
      ?? null;
  } catch {
    redirect("/login");
  }

  if (!member) {
    redirect("/onboarding");
  }

  // 受限页面（销售工具机制）：计算当前账户不可见的导航路由前缀，供侧栏隐藏入口
  const hiddenNavRoutes = await resolveHiddenNavRoutes();

  return (
    <AppShell workspaceId={member.workspaceId} hiddenNavRoutes={hiddenNavRoutes}>
      {children}
      <WorkspaceOverlays />
      <Toaster richColors closeButton position="bottom-right" />
    </AppShell>
  );
}
