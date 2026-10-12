/**
 * Profile API — 用户资料与社交连接状态
 * Phase 2: 真实 Prisma 实现（替换旧 mock）
 */
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { writeAuditLog } from "@/lib/server/audit";
import { buildWorkspaceContext } from "@/lib/workspace";

export async function GET() {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "请先登录" }, { status: 401 });

  try {
    const user = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: {
        name: true,
        email: true,
        image: true,
        createdAt: true,
      },
    });

    // 查询 OAuth 连接状态
    const oauthAccounts = await prisma.account.findMany({
      where: { userId: session.user.id },
      select: { provider: true, providerAccountId: true },
    });

    const twitterConnected = oauthAccounts.some((a) => a.provider === "twitter");
    const discordConnected = oauthAccounts.some((a) => a.provider === "discord");
    const googleConnected = oauthAccounts.some((a) => a.provider === "google");

    // 连接状态仅返回 connected 标记（基于 Account 表真实记录）
    // 不再返回假 username 字段 —— Prisma Account 模型未存储 provider 侧用户名，
    // 返回 "已连接" 字符串属于硬编码假数据，已移除
    return NextResponse.json({
      name: user?.name,
      email: user?.email,
      avatar: user?.image,
      joinedAt: user?.createdAt?.toISOString().split("T")[0],
      connections: {
        twitter: { connected: twitterConnected },
        discord: { connected: discordConnected },
        google: { connected: googleConnected },
      },
    });
  } catch (error) {
    console.error("Failed to get profile:", error);
    return NextResponse.json({ error: "获取资料失败" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "请先登录" }, { status: 401 });

  const ctx = await buildWorkspaceContext(req);

  try {
    const body = await req.json();
    const { name, avatar, action, platform } = body;

    if (action === "disconnect") {
      if (!platform || !["twitter", "discord", "google"].includes(platform)) {
        return NextResponse.json({ error: "不支持的第三方平台" }, { status: 400 });
      }
      const deleted = await prisma.account.deleteMany({
        where: {
          userId: session.user.id,
          provider: platform,
        },
      });
      // P0-H2 修复：断开 OAuth 账户是安全敏感写操作，必须写审计
      if (deleted.count > 0) {
        await writeAuditLog({
          actor: session.user.email || session.user.id,
          action: "user.oauth.disconnect",
          targetType: "Account",
          targetId: `${session.user.id}:${platform}`,
          detail: `断开第三方账户连接: ${platform}`,
          workspaceId: ctx.workspaceId,
          riskLevel: "medium",
          contextSnapshot: { platform, deletedCount: deleted.count },
        });
      }
      return NextResponse.json({ success: true });
    }

    if (name) {
      await prisma.user.update({
        where: { id: session.user.id },
        data: { name },
      });
      // P0-H2 修复：修改用户名是身份信息变更，必须写审计
      await writeAuditLog({
        actor: session.user.email || session.user.id,
        action: "user.profile.update",
        targetType: "User",
        targetId: session.user.id,
        detail: `修改用户名`,
        workspaceId: ctx.workspaceId,
        riskLevel: "low",
        contextSnapshot: { newName: name },
      });
    }

    if (avatar && typeof avatar === "string" && avatar.trim().length > 0) {
      // 头像 URL 仅接受站内 /uploads 路径或 http(s) 绝对地址，避免写入任意字符串
      const trimmedAvatar = avatar.trim();
      if (/^(\/uploads\/|https?:\/\/)/.test(trimmedAvatar)) {
        await prisma.user.update({
          where: { id: session.user.id },
          data: { image: trimmedAvatar },
        });
        await writeAuditLog({
          actor: session.user.email || session.user.id,
          action: "user.profile.update",
          targetType: "User",
          targetId: session.user.id,
          detail: `更新头像`,
          workspaceId: ctx.workspaceId,
          riskLevel: "medium",
          contextSnapshot: { imageUrl: trimmedAvatar },
        });
      }
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Failed to update profile:", error);
    return NextResponse.json({ error: "更新资料失败" }, { status: 500 });
  }
}
