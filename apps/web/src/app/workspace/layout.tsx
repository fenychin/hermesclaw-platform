import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import type { ReactNode } from "react";
import WorkspaceProvider from "./workspace-provider";

/**
 * 开发环境认证绕过（仅 DEV_BYPASS_AUTH=true && NODE_ENV=development 时生效）
 *
 * 用于 Playwright E2E 测试和本地开发：跳过 session/用户/工作空间检查，
 * 直接通过 x-workspace-id header 指定 workspaceId。
 *
 * 生产环境此开关无效，仍走完整认证流程。
 */
function isDevAuthBypassEnabled(): boolean {
  return (
    process.env.NODE_ENV === "development" &&
    process.env.DEV_BYPASS_AUTH === "true"
  );
}

export default async function WorkspaceLayout({ children }: { children: ReactNode }) {
  // 开发 bypass：跳过 session/用户/工作空间检查，直接渲染 children
  // workspaceId 由 buildWorkspaceContext 从 x-workspace-id header 解析
  if (isDevAuthBypassEnabled()) {
    return <WorkspaceProvider workspaceId="__dev_bypass__">{children}</WorkspaceProvider>;
  }

  // 1. 检查 Session
  const session = await auth();
  if (!session?.user?.id) {
    redirect("/login");
  }

  // 2. 检查用户是否仍然存在（数据库重建后旧 JWT 里的 userId 可能已失效）
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { id: true },
  });
  if (!user) {
    redirect("/login");
  }

  // 3. 检查是否有关联工作空间，如果没有，强制重定向至引导页
  // 2026-08-10 租户隔离修复：优先选择非 "default" 的独立 workspace（同 (workspace)/layout.tsx）
  const memberships = await prisma.workspaceMember.findMany({
    where: { userId: session.user.id },
    select: { workspaceId: true },
    orderBy: { createdAt: "desc" },
  });
  const member = memberships.find((m) => m.workspaceId !== "default") ?? memberships[0] ?? null;

  if (!member) {
    redirect("/onboarding");
  }

  return <WorkspaceProvider workspaceId={member.workspaceId}>{children}</WorkspaceProvider>;
}
