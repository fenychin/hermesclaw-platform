/**
 * Workspace Session Helper — 从 auth session 解析 workspaceId
 *
 * P1-10 修复：消除前端页面直接 import prisma 的违规模式
 * Server Component 通过此 helper 获取 workspaceId，不需要直接查询数据库
 */

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

/**
 * 从当前 auth session 解析 workspaceId
 *
 * 返回当前用户所属的第一个 workspace，若无则返回 null
 * 调用方必须处理 null 情况（通常是重定向到登录页）
 */
export async function getWorkspaceIdFromSession(): Promise<string | null> {
  const session = await auth();
  if (!session?.user?.id) return null;

  const member = await prisma.workspaceMember.findFirst({
    where: { userId: session.user.id },
    select: { workspaceId: true },
  });

  return member?.workspaceId ?? null;
}
