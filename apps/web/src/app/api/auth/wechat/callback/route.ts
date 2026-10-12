import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  isWechatStateExpired,
  exchangeWechatCode,
  isWechatMock,
} from "@/lib/server/wechat";

// ============================================================
// GET /api/auth/wechat/callback —— 微信开放平台扫码回调（真实通道）
//
// 流程：code+state 校验 → exchangeWechatCode 换取身份 →
// state 置为 CONFIRMED → 按会话模式回跳：
//   - login：302 回 /login?wechat_state={state}，登录页恢复轮询，
//     登录完成逻辑统一在 /status 接口（邀约制 fail-closed +
//     原子消费 + otpTicket 签发）
//   - bind ：302 回 /settings/security?wechat_state={state}，
//     设置页自动完成绑定落库（/bind）
//
// 失败路径统一 302 回 /login?error=wechat-*（与 oauth-invite-only
// 错误展示模式一致），不向回调 URL 泄露细节。
// ============================================================

export async function GET(req: NextRequest) {
  // mock 模式下本接口无意义（扫码确认走 /mock-confirm），直接回登录页
  if (isWechatMock()) {
    return NextResponse.redirect(new URL("/login", req.url));
  }

  try {
    const code = req.nextUrl.searchParams.get("code");
    const state = req.nextUrl.searchParams.get("state");
    if (!code || !state || !/^[a-f0-9]{64}$/.test(state)) {
      return NextResponse.redirect(new URL("/login?error=wechat-callback", req.url));
    }

    const row = await prisma.wechatLoginState.findUnique({ where: { state } });
    if (!row || row.status !== "PENDING" || isWechatStateExpired(row.expiresAt)) {
      return NextResponse.redirect(new URL("/login?error=wechat-expired", req.url));
    }

    const profile = await exchangeWechatCode(code);
    const updated = await prisma.wechatLoginState.updateMany({
      where: { state, status: "PENDING" },
      data: {
        status: "CONFIRMED",
        unionId: profile.unionId,
        openId: profile.openId,
        nickname: profile.nickname ?? null,
        avatar: profile.avatar ?? null,
      },
    });
    if (updated.count === 0) {
      return NextResponse.redirect(new URL("/login?error=wechat-expired", req.url));
    }

    // bind 模式：回设置页完成绑定落库；login 模式：回登录页恢复轮询
    const returnPath = row.mode === "bind" ? "/settings/security" : "/login";
    return NextResponse.redirect(new URL(`${returnPath}?wechat_state=${state}`, req.url));
  } catch (error) {
    console.error("WeChat callback error:", error);
    return NextResponse.redirect(new URL("/login?error=wechat-callback", req.url));
  }
}
