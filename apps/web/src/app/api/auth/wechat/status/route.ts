import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { rateLimitDistributed, getClientIp } from "@/lib/rate-limit";
import { findUserByWechat, isWechatStateExpired } from "@/lib/server/wechat";
import { createOtpTicket } from "@/lib/server/otp-ticket";
import { ensurePostLoginProvisioning, recordLoginAttempt } from "@/lib/server/auth-provision";

// ============================================================
// GET /api/auth/wechat/status?state=... —— 轮询扫码状态并完成登录
//
// 状态机：PENDING → CONFIRMED → CONSUMED（5 分钟未确认视为 EXPIRED）
// 返回：PENDING | CONFIRMED_BIND | OK | DENIED | CONSUMED | EXPIRED
//
// 登录完成逻辑（mode=login，CONFIRMED 时）：
// - 邀约制 fail-closed（决策 3A）：按微信身份查找账户，不存在/禁用
//   一律 DENIED（与 Google OAuth oauth-invite-only 同策略），
//   绑定入口仅在已登录的设置页开放
// - 原子消费 state（updateMany where status=CONFIRMED），并发轮询
//   仅一个请求能签发凭证
// - workspace 供给 + LoginAttempt 审计 + 一次性 otpTicket，
//   前端 signIn("credentials", { email, otpTicket }) 建立会话
// ============================================================

const STATE_PATTERN = /^[a-f0-9]{64}$/;

export async function GET(req: NextRequest) {
  try {
    const ip = getClientIp(req);
    // 前端 2s/次轮询，限流放宽到 60 次/分钟
    if (!(await rateLimitDistributed(`wechat:status:ip:${ip}`, 60, 60_000))) {
      return NextResponse.json({ error: "请求过于频繁，请稍后重试" }, { status: 429 });
    }

    const state = req.nextUrl.searchParams.get("state") ?? "";
    if (!STATE_PATTERN.test(state)) {
      return NextResponse.json({ error: "参数错误" }, { status: 400 });
    }

    const row = await prisma.wechatLoginState.findUnique({ where: { state } });
    if (!row || row.status === "FAILED" || isWechatStateExpired(row.expiresAt)) {
      return NextResponse.json({ status: "EXPIRED" });
    }
    if (row.status === "CONSUMED") {
      return NextResponse.json({ status: "CONSUMED" });
    }
    if (row.status === "PENDING") {
      return NextResponse.json({
        status: "PENDING",
        expiresIn: Math.max(0, Math.floor((row.expiresAt.getTime() - Date.now()) / 1000)),
      });
    }

    // CONFIRMED：绑定模式由设置页 /bind 接口完成，登录页不消费
    if (row.mode === "bind") {
      return NextResponse.json({ status: "CONFIRMED_BIND" });
    }

    const unionId = row.unionId ?? "";
    const openId = row.openId ?? "";
    const user = unionId && openId ? await findUserByWechat(unionId, openId) : null;

    // 邀约制 fail-closed：未绑定/已禁用账户统一 DENIED
    if (!user || user.status === "DISABLED") {
      const consumed = await prisma.wechatLoginState.updateMany({
        where: { state, status: "CONFIRMED" },
        data: { status: "CONSUMED" },
      });
      if (consumed.count === 0) {
        return NextResponse.json({ status: "CONSUMED" });
      }
      if (user) {
        await recordLoginAttempt(user.email, false, ip, req.headers.get("user-agent") ?? undefined);
      }
      return NextResponse.json({
        status: "DENIED",
        error:
          "该微信未绑定有效账户。微信登录仅面向已受邀开通的账户，请使用账号密码登录，或在登录后前往「设置 → 安全」绑定微信",
      });
    }

    // 原子消费：并发轮询下仅一个请求完成登录
    const consumed = await prisma.wechatLoginState.updateMany({
      where: { state, status: "CONFIRMED" },
      data: { status: "CONSUMED" },
    });
    if (consumed.count === 0) {
      return NextResponse.json({ status: "CONSUMED" });
    }

    await recordLoginAttempt(user.email, true, ip, req.headers.get("user-agent") ?? undefined);
    const { workspaceId } = await ensurePostLoginProvisioning(user);

    return NextResponse.json({
      status: "OK",
      user: { id: user.id, email: user.email, name: user.name },
      workspaceId,
      mustChangePassword: user.mustChangePassword,
      otpTicket: createOtpTicket(user.id),
    });
  } catch (error) {
    console.error("WeChat status API error:", error);
    return NextResponse.json({ error: "查询扫码状态失败" }, { status: 500 });
  }
}
