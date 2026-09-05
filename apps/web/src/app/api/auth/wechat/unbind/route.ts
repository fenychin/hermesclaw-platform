import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { rateLimitDistributed } from "@/lib/rate-limit";
import { writeAuditLog } from "@/lib/server/audit";
import { checkOriginForCsrf } from "@/lib/server/api-handler";

// ============================================================
// POST /api/auth/wechat/unbind —— 设置页微信解绑（已登录用户）
//
// 前置校验：账户必须已有密码（邀约账户均具备），否则解绑后将
// 无任何登录方式，直接拒绝（fail-closed）。
// 审计留痕对齐设置页安全操作（H-05 模式：CSRF + 限流 + audit）。
// ============================================================

export async function POST(req: NextRequest) {
  const csrfError = checkOriginForCsrf(req);
  if (csrfError) return csrfError;

  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "请先登录" }, { status: 401 });

  if (!(await rateLimitDistributed(`wechat:unbind:${session.user.id}`, 5, 60_000))) {
    return NextResponse.json({ error: "操作过于频繁，请稍后再试" }, { status: 429 });
  }

  try {
    const user = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { email: true, password: true, wechatUnionId: true, wechatOpenId: true },
    });
    if (!user) return NextResponse.json({ error: "账户不存在" }, { status: 404 });

    if (!user.wechatUnionId && !user.wechatOpenId) {
      return NextResponse.json({ error: "当前账户未绑定微信" }, { status: 400 });
    }
    if (!user.password) {
      return NextResponse.json(
        { error: "请先设置账户密码后再解绑微信，否则将无法登录" },
        { status: 400 },
      );
    }

    await prisma.user.update({
      where: { id: session.user.id },
      data: { wechatUnionId: null, wechatOpenId: null },
    });

    const membership = await prisma.workspaceMember.findFirst({
      where: { userId: session.user.id },
      select: { workspaceId: true },
      orderBy: { createdAt: "asc" },
    });
    await writeAuditLog({
      actor: user.email || session.user.id,
      action: "user.wechat.unbind",
      targetType: "user",
      targetId: session.user.id,
      detail: "用户解绑微信扫码登录",
      workspaceId: membership?.workspaceId ?? session.user.id,
      riskLevel: "medium",
      contextSnapshot: { wechatBound: false },
    });

    return NextResponse.json({ success: true, bound: false });
  } catch (error) {
    console.error("WeChat unbind API error:", error);
    return NextResponse.json({ error: "解绑失败，请稍后重试" }, { status: 500 });
  }
}
