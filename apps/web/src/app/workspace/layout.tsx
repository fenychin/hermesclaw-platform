import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import type { ReactNode } from "react";
import WorkspaceProvider from "./workspace-provider";
import { safeAuth } from "@/lib/server/auth-safe";
import { resolveHiddenNavRoutes } from "@/lib/server/restricted-page-access";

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
  // 受限页面（销售工具机制）：按当前账户计算需隐藏的导航入口
  // （dev bypass 无 session 时 fail-closed 全部隐藏；生产路径在下方 session 校验后再算一次）
  const hiddenNavRoutes = await resolveHiddenNavRoutes();

  // 开发 bypass：跳过 session/用户/工作空间检查，直接渲染 children
  // workspaceId 由 buildWorkspaceContext 从 x-workspace-id header 解析
  if (isDevAuthBypassEnabled()) {
    // 2026-09-05 guest 500 修复：注入 DB 中真实存在的 workspaceId。
    // 此前注入字面量 "__dev_bypass__" 会被前端 store 原样写入 x-workspace-id，
    // 导致 conversation.create 等写操作因外键违反抛 500（Workspace 表无此行）。
    // DB 不可用时保持占位符渲染页面，错误在 API 层以 UnauthorizedError 明确暴露。
    //
    // 2026-11-03 PPT 插件挂载修复：不再盲取「DB 第一个 workspace（createdAt asc）」。
    // 该回退在诊断/压测工作空间（如 ws-diag-eval，0 技能 0 插件）早于业务工作空间
    // 创建时会解析到空工作空间，导致插件菜单恒为空态（无法挂载 PPT 插件）。
    // 优先取 DEV_BYPASS_WORKSPACE_ID（.env.local 指定业务工作空间），仅当其
    // 在 DB 中真实存在才采用；否则保持旧回退（首个 workspace）。
    let devWorkspaceId = "__dev_bypass__";
    try {
      const bypassTarget = process.env.DEV_BYPASS_WORKSPACE_ID?.trim();
      if (bypassTarget) {
        const exists = await prisma.workspace.findFirst({
          where: { id: bypassTarget },
          select: { id: true },
        });
        if (exists?.id) devWorkspaceId = exists.id;
      }
      if (devWorkspaceId === "__dev_bypass__") {
        const firstWs = await prisma.workspace.findFirst({
          select: { id: true },
          orderBy: { createdAt: "asc" },
        });
        if (firstWs?.id) devWorkspaceId = firstWs.id;
      }
    } catch {
      // 忽略 DB 异常，保底渲染（与原行为一致）
    }
    return <WorkspaceProvider workspaceId={devWorkspaceId} hiddenNavRoutes={hiddenNavRoutes}>{children}</WorkspaceProvider>;
  }

  // 1. 检查 Session
  const session = await safeAuth();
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

  return <WorkspaceProvider workspaceId={member.workspaceId} hiddenNavRoutes={hiddenNavRoutes}>{children}</WorkspaceProvider>;
}
