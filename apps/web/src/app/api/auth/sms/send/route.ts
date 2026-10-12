import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { rateLimitDistributed, getClientIp } from "@/lib/rate-limit";
import { z } from "zod";
import { issueSmsCode } from "@/lib/server/verification-code";
import { sendSmsCode } from "@/lib/server/sms";
import { validateTurnstile, isTurnstileBypassed } from "@/lib/server/turnstile-verify";

// ============================================================
// POST /api/auth/sms/send —— 发送手机登录验证码
//
// 邀约注册制（决策 3A）：仅向已存在且启用的账户发送验证码，
// 响应文案统一，防手机号枚举（不泄露号码是否受邀）。
//
// 防线（对齐 /api/auth/login 既有模式）：
// - Turnstile 人机验证（DISABLE_TURNSTILE 仅非生产生效，S-R3 fail-closed）
// - IP 限流 3 次/分钟
// - 手机号 1 次/60 秒 + 5 次/天
// ============================================================

const sendSchema = z.object({
  phone: z.string().regex(/^1[3-9]\d{9}$/, "请输入有效的中国大陆手机号"),
  turnstileToken: z.string().optional(),
});

export async function POST(req: NextRequest) {
  try {
    const ip = getClientIp(req);
    if (!(await rateLimitDistributed(`sms:send:ip:${ip}`, 3, 60_000))) {
      return NextResponse.json({ error: "验证码发送过于频繁，请稍后重试" }, { status: 429 });
    }

    const body = await req.json();
    const validation = sendSchema.safeParse(body);
    if (!validation.success) {
      const firstError = validation.error.issues[0]?.message || "输入校验失败";
      return NextResponse.json({ error: firstError }, { status: 400 });
    }

    const { phone, turnstileToken } = validation.data;

    // Turnstile：与 login 路由同一校验与 bypass 规则
    let isTurnstileValid = false;
    if (isTurnstileBypassed()) {
      isTurnstileValid = true;
    } else if (turnstileToken) {
      isTurnstileValid = await validateTurnstile(turnstileToken);
    }
    if (!isTurnstileValid) {
      return NextResponse.json({ error: "人机验证失败，请重新验证" }, { status: 400 });
    }

    // 手机号维度频控：60 秒 1 次 + 每天 5 次
    if (!(await rateLimitDistributed(`sms:send:phone:${phone}`, 1, 60_000))) {
      return NextResponse.json({ error: "验证码已发送，请 1 分钟后再试" }, { status: 429 });
    }
    if (!(await rateLimitDistributed(`sms:send:phone:daily:${phone}`, 5, 24 * 60 * 60_000))) {
      return NextResponse.json({ error: "今日验证码发送次数已达上限，请明天再试" }, { status: 429 });
    }

    // 防枚举：仅对已存在且启用的账户真实发码；不存在/禁用一律走统一文案
    const user = await prisma.user.findUnique({ where: { email: phone } });
    const shouldSend = !!user && user.status === "ACTIVE";

    if (shouldSend) {
      const code = await issueSmsCode(phone);
      try {
        await sendSmsCode(phone, code);
      } catch (err) {
        console.error("SMS send failed:", err);
        return NextResponse.json({ error: "验证码发送失败，请稍后重试" }, { status: 502 });
      }
    }

    return NextResponse.json({
      success: true,
      // 统一文案：无论号码是否受邀均一致，防枚举
      message: "若该手机号已受邀开通账户，验证码将发送至您的手机，5 分钟内有效",
    });
  } catch (error) {
    console.error("SMS send API error:", error);
    return NextResponse.json({ error: "验证码发送失败，请稍后重试" }, { status: 500 });
  }
}
