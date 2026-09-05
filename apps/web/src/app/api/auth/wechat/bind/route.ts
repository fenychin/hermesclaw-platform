import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { rateLimitDistributed } from "@/lib/rate-limit";
import { z } from "zod";
import { writeAuditLog } from "@/lib/server/audit";
import { checkOriginForCsrf } from "@/lib/server/api-handler";
import { isWechatStateExpired } from "@/lib/server/wechat";

// ============================================================
// /api/auth/wechat/bind —— 设置页微信绑定（已登录用户）
//
// GET  ：查询当前账户绑定状态（仅返回布尔，不泄露微信标识）
// POST ：{ state } —— 扫码确认（CONFIRMED）后落库绑定
//
// 安全约束：
// - 会话 + CSRF Origin 校验（写操作，H-05 模式）
// - 绑定冲突 fail-closed：微信已被其他账户绑定 / 当前账户已绑
//   其他微信均 409（DB 唯一约束为最终防线，应用层先行拦截给文案）
// - state 单次消费（原子 updateMany），5 分钟时效
// ============================================================

const bindSchema = z.object({
  state: z.string().regex(/^[a-f0-9]{64}$/, "state 参数无效"),
});

async function resolveWorkspaceId(userId: string): Promise<string | undefined> {
  const membership = await prisma.workspaceMember.findFirst({
    where: { userId },
    select: { workspaceId: true },
    orderBy: { createdAt: "asc" },
  });
  return membership?.workspaceId;
}

export async function GET() {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "请先登录" }, { status: 401 });

  try {
    const user = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { wechatUnionId: true, wechatOpenId: true },
    });
    if (!user) return NextResponse.json({ error: "账户不存在" }, { status: 404 });

    return NextResponse.json({
      bound: !!(user.wechatUnionId || user.wechatOpenId),
    });
  } catch (error) {
    console.error("WeChat bind status error:", error);
    return NextResponse.json({ error: "获取绑定状态失败" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const csrfError = checkOriginForCsrf(req);
  if (csrfError) return csrfError;

  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "请先登录" }, { status: 401 });

  if (!(await rateLimitDistributed(`wechat:bind:${session.user.id}`, 5, 60_000))) {
    return NextResponse.json({ error: "操作过于频繁，请稍后再试" }, { status: 429 });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const validation = bindSchema.safeParse(body ?? {});
    if (!validation.success) {
      return NextResponse.json({ error: "参数错误" }, { status: 400 });
    }
    const { state } = validation.data;

    const row = await prisma.wechatLoginState.findUnique({ where: { state } });
    if (
      !row ||
      row.mode !== "bind" ||
      row.status !== "CONFIRMED" ||
      isWechatStateExpired(row.expiresAt) ||
      !row.unionId ||
      !row.openId
    ) {
      return NextResponse.json({ error: "二维码无效或已过期，请重新扫码" }, { status: 400 });
    }

    // 冲突检查：微信已被其他账户绑定 / 当前账户已绑定其他微信
    const takenByOther = await prisma.user.findFirst({
      where: {
        OR: [{ wechatUnionId: row.unionId }, { wechatOpenId: row.openId }],
        NOT: { id: session.user.id },
      },
      select: { id: true },
    });
    if (takenByOther) {
      return NextResponse.json({ error: "该微信已绑定其他账户" }, { status: 409 });
    }

    const self = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { email: true, wechatUnionId: true, wechatOpenId: true },
    });
    if (!self) return NextResponse.json({ error: "账户不存在" }, { status: 404 });
    if (self.wechatUnionId || self.wechatOpenId) {
      return NextResponse.json(
        { error: "当前账户已绑定微信，请先解绑后再重新绑定" },
        { status: 409 },
      );
    }

    // 原子消费 state + 落库绑定（DB 唯一约束兜底并发换绑冲突）
    const consumed = await prisma.wechatLoginState.updateMany({
      where: { state, status: "CONFIRMED" },
      data: { status: "CONSUMED" },
    });
    if (consumed.count === 0) {
      return NextResponse.json({ error: "二维码已被使用，请重新扫码" }, { status: 409 });
    }

    try {
      await prisma.user.update({
        where: { id: session.user.id },
        data: { wechatUnionId: row.unionId, wechatOpenId: row.openId },
      });
    } catch (err) {
      // P2002 唯一约束冲突：并发下微信被其他账户抢绑
      console.error("WeChat bind conflict:", err);
      return NextResponse.json({ error: "该微信已绑定其他账户" }, { status: 409 });
    }

    const workspaceId = await resolveWorkspaceId(session.user.id);
    await writeAuditLog({
      actor: self.email || session.user.id,
      action: "user.wechat.bind",
      targetType: "user",
      targetId: session.user.id,
      detail: "用户绑定微信扫码登录",
      workspaceId: workspaceId ?? session.user.id,
      riskLevel: "medium",
      contextSnapshot: { wechatBound: true },
    });

    return NextResponse.json({ success: true, bound: true });
  } catch (error) {
    console.error("WeChat bind API error:", error);
    return NextResponse.json({ error: "绑定失败，请稍后重试" }, { status: 500 });
  }
}
