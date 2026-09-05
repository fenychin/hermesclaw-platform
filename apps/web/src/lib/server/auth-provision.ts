import "server-only";
import { prisma } from "@/lib/prisma";
import { invalidateWorkspaceCache } from "@/lib/workspace";

// ============================================================
// 登录后 workspace 供给（与 /api/auth/login 保持同一模型）
//
// - 零成员关系用户：创建独立个人沙箱 workspace（ws-user-{uuid}, OWNER）
//   与邀约审批/兑换流程同一供给模型，保证账户数据完全隔离
// - 已有成员关系用户：保持不变，解析真实 workspaceId 返回
// - 清除 RBAC WorkspaceContext 缓存，防角色变更后 5 分钟 TTL 内脏读
//
// 供 手机验证码登录 / 微信扫码登录 两个新通道复用；
// /api/auth/login 维持原内联实现（安全加固路径，避免回归风险）。
// ============================================================

export interface PostLoginProvisioning {
  workspaceId: string;
  provisioned: boolean;
}

export async function ensurePostLoginProvisioning(user: {
  id: string;
  email: string;
}): Promise<PostLoginProvisioning> {
  const existingMemberships = await prisma.workspaceMember.findMany({
    where: { userId: user.id },
    select: { workspaceId: true, role: true },
  });

  let provisionedWorkspaceId: string | undefined;
  let provisioned = false;
  if (existingMemberships.length === 0) {
    const personalWorkspaceId = `ws-user-${crypto.randomUUID()}`;
    await prisma.$transaction([
      prisma.workspace.create({
        data: {
          id: personalWorkspaceId,
          name: `${user.email} 的个人工作区`,
          plan: "free",
          status: "active",
        },
      }),
      prisma.workspaceMember.create({
        data: { workspaceId: personalWorkspaceId, userId: user.id, role: "OWNER" },
      }),
    ]);
    provisionedWorkspaceId = personalWorkspaceId;
    provisioned = true;
  }

  invalidateWorkspaceCache(user.id);

  const resolvedWorkspaceId =
    existingMemberships.find((m) => m.workspaceId !== "default")?.workspaceId ??
    existingMemberships[0]?.workspaceId ??
    provisionedWorkspaceId;
  if (!resolvedWorkspaceId) {
    throw new Error("登录供给失败：未能解析用户 workspace");
  }

  return { workspaceId: resolvedWorkspaceId, provisioned };
}

/** 记录登录尝试（成功/失败），与 /api/auth/login 共用 LoginAttempt 锁定链路 */
export async function recordLoginAttempt(
  email: string,
  success: boolean,
  ip: string,
  userAgent?: string,
): Promise<void> {
  await prisma.loginAttempt.create({
    data: { email, success, ip, userAgent },
  });
}
