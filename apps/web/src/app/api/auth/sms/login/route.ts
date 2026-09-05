import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { rateLimitDistributed, getClientIp } from "@/lib/rate-limit";
import { z } from "zod";
import { verifyAndConsumeSmsCode } from "@/lib/server/verification-code";
import { createOtpTicket } from "@/lib/server/otp-ticket";
import { ensurePostLoginProvisioning, recordLoginAttempt } from "@/lib/server/auth-provision";
import { validateTurnstile, isTurnstileBypassed } from "@/lib/server/turnstile-verify";

// ============================================================
// POST /api/auth/sms/login —— 手机验证码登录（邀约制：仅已邀约账户）
//
// 流程：验码（单次消费/5 次尝试/5 分钟时效）→ 账户检查（存在/启用/
// 锁定）→ workspace 供给 → 签发一次性 otpTicket →
// 前端 signIn("credentials", { email, otpTicket }) 建立 JWT 会话。
//
// 安全设计（对齐 /api/auth/login）：
// - IP 5 次/分钟 + 手机号 5 次/15 分钟（H-10 防锁定 DoS）
// - Turnstile（S-R3 fail-closed）
// - LoginAttempt 锁定链路（最近 5 次全失败锁 15 分钟，P3 N-02）
// - 错误文案统一，防枚举
// ============================================================

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_WINDOW_MS = 15 * 60 * 1000;

const loginSchema = z.object({
  phone: z.string().regex(/^1[3-9]\d{9}$/, "请输入有效的中国大陆手机号"),
  code: z.string().regex(/^\d{6}$/, "请输入 6 位数字验证码"),
  turnstileToken: z.string().optional(),
});

async function isAccountLocked(phone: string): Promise<boolean> {
  const windowStart = new Date(Date.now() - LOCKOUT_WINDOW_MS);
  // 与 login 路由一致（P3 N-02）：查询最近 5 次（含成功），全部失败才锁定
  const recentAttempts = await prisma.loginAttempt.findMany({
    where: { email: phone, createdAt: { gte: windowStart } },
    orderBy: { createdAt: "desc" },
    take: MAX_FAILED_ATTEMPTS,
  });
  if (recentAttempts.length < MAX_FAILED_ATTEMPTS) return false;
  return recentAttempts.every((a) => a.success === false);
}

export async function POST(req: NextRequest) {
  try {
    const ip = getClientIp(req);
    if (!(await rateLimitDistributed(`sms:login:ip:${ip}`, 5, 60_000))) {
      return NextResponse.json({ error: "登录尝试过于频繁，请稍后重试" }, { status: 429 });
    }

    const body = await req.json();
    const validation = loginSchema.safeParse(body);
    if (!validation.success) {
      const firstError = validation.error.issues[0]?.message || "输入校验失败";
      return NextResponse.json({ error: firstError }, { status: 400 });
    }

    const { phone, code, turnstileToken } = validation.data;

    // H-10 对齐：手机号维度限流独立于 IP，防锁定 DoS
    if (!(await rateLimitDistributed(`sms:login:phone:${phone}`, 5, 15 * 60_000))) {
      return NextResponse.json({ error: "该账户登录尝试过多，请 15 分钟后再试" }, { status: 429 });
    }

    let isTurnstileValid = false;
    if (isTurnstileBypassed()) {
      isTurnstileValid = true;
    } else if (turnstileToken) {
      isTurnstileValid = await validateTurnstile(turnstileToken);
    }
    if (!isTurnstileValid) {
      return NextResponse.json({ error: "人机验证失败，请重新验证" }, { status: 400 });
    }

    // 账户锁定检查
    if (await isAccountLocked(phone)) {
      return NextResponse.json({ error: "账户已被临时锁定，请 15 分钟后再试" }, { status: 429 });
    }

    // 验码（原子自增尝试次数 + 单次消费）
    const verifyResult = await verifyAndConsumeSmsCode(phone, code);
    if (verifyResult !== "ok") {
      await recordLoginAttempt(phone, false, ip, req.headers.get("user-agent") ?? undefined);
      return NextResponse.json({ error: "验证码错误或已过期，请重新获取" }, { status: 400 });
    }

    // 邀约制 fail-closed：不存在/禁用账户统一文案（验证码只有受邀账户能收到，
    // 此分支正常仅在码发出后账户被禁用的窗口内触达）
    const user = await prisma.user.findUnique({ where: { email: phone } });
    if (!user || user.status === "DISABLED") {
      await recordLoginAttempt(phone, false, ip, req.headers.get("user-agent") ?? undefined);
      return NextResponse.json({ error: "验证码错误或已过期，请重新获取" }, { status: 403 });
    }

    await recordLoginAttempt(phone, true, ip, req.headers.get("user-agent") ?? undefined);

    // workspace 供给（与密码登录同一模型：零成员用户创建独立沙箱）
    const { workspaceId } = await ensurePostLoginProvisioning(user);

    return NextResponse.json({
      success: true,
      user: { id: user.id, email: user.email, name: user.name },
      workspaceId,
      // 邀约闭环：初始密码账户验证码登录后仍需完成强制改密
      mustChangePassword: user.mustChangePassword,
      // 一次性登录票据：前端 signIn("credentials", { email, otpTicket }) 建立会话
      otpTicket: createOtpTicket(user.id),
    });
  } catch (error) {
    console.error("SMS login API error:", error);
    return NextResponse.json({ error: "登录失败，请稍后重试" }, { status: 500 });
  }
}
