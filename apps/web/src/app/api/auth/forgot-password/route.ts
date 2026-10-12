/**
 * Forgot Password API — 发送重置密码邮件
 * Phase 2: 真实邮件服务 + Prisma Token 持久化（替换旧 console.log mock）
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { rateLimitDistributed, getClientIp } from "@/lib/rate-limit";
import { sendPasswordResetEmail } from "@/lib/server/mail-service";
import { generateRawToken, hashToken } from "@/lib/server/invite/token-hash";
import { z } from "zod";

const forgotPasswordSchema = z.object({
  email: z.string().email("请输入有效的邮箱地址"),
});

export async function POST(req: NextRequest) {
  try {
    // Rate limit: 每分钟 3 次（防邮箱枚举）
    // H-02/H-03 修复：使用 getClientIp 防 IP 伪造 + rateLimitDistributed 支持多实例
    const ip = getClientIp(req);
    if (!(await rateLimitDistributed(`forgot-password:${ip}`, 3, 60_000))) {
      return NextResponse.json({ error: "请求过于频繁，请稍后重试" }, { status: 429 });
    }

    const body = await req.json();
    const validation = forgotPasswordSchema.safeParse(body);
    if (!validation.success) {
      const firstError = validation.error.issues[0]?.message || "邮箱格式有误";
      return NextResponse.json({ error: firstError }, { status: 400 });
    }

    const { email } = validation.data;

    // 查找用户
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) {
      // 防枚举：邮箱不存在也返回成功消息
      return NextResponse.json({
        success: true,
        message: "如果该邮箱已注册，您将收到重置密码邮件",
      });
    }

    // P3 N-09 修复：创建新 token 前，失效该用户所有未使用的旧 token
    // —— 防止用户多次点击"忘记密码"生成多个有效 token，扩大攻击窗口
    await prisma.passwordResetToken.updateMany({
      where: { userId: user.id, usedAt: null },
      data: { usedAt: new Date() },
    });

    // 生成密码重置 Token（1 小时有效）
    // H-07 修复：Token 存储 hash 而非明文，防止数据库泄露后被直接使用
    const rawToken = generateRawToken(); // 32 字节随机，高熵
    const tokenHash = hashToken(rawToken); // sha256 hash
    const expiresAt = new Date(Date.now() + 3600_000); // 1 小时

    await prisma.passwordResetToken.create({
      data: {
        userId: user.id,
        token: tokenHash, // 存储 hash 而非明文
        expiresAt,
      },
    });

    // P3 N-08 修复：resetUrl 移除 email 参数
    // —— URL 中的 query 会被代理/CDN/浏览器历史/Referer 头记录，导致 email 明文泄露
    // —— reset-password 接口通过 token → userId → user 关联，email 参数冗余
    const baseUrl = process.env.NEXT_PUBLIC_APP_URL || req.nextUrl.origin;
    const resetUrl = `${baseUrl}/reset-password?token=${rawToken}`;
    const sent = await sendPasswordResetEmail(email, resetUrl);

    if (!sent) {
      // P3 N-07 修复：邮件发送失败也返回统一成功响应，防邮箱枚举
      // —— 内部记录失败日志，不向前端暴露差异
      // 2026-09 修复：不再仅 console.error 一行，补充「失败原因」结构化日志 + 审计留痕，
      //   否则用户在「邮件已发送」提示下永远收不到重置邮件，运维也无从得知 SMTP 实际不可用
      console.error("[forgot-password] 邮件发送失败（不暴露给前端）:", {
        userId: user.id,
        smtpHost: process.env.SMTP_HOST ? "configured" : "not-configured",
        resend: process.env.RESEND_API_KEY ? "configured" : "not-configured",
      });
      try {
        const { writeAuditLog } = await import("@/lib/server/audit");
        const { SYSTEM_WORKSPACE_ID } = await import("@/lib/server/system-workspace");
        await writeAuditLog({
          actor: user.email || user.id,
          action: "password.reset_email_send_failed",
          targetType: "user",
          targetId: user.id,
          detail: "密码重置邮件投递失败（SMTP/Resend 通道异常），用户侧不可见",
          workspaceId: SYSTEM_WORKSPACE_ID,
          riskLevel: "high",
          contextSnapshot: {
            userId: user.id,
            ip,
            hasSmtp: Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASSWORD),
            hasResend: Boolean(process.env.RESEND_API_KEY),
          },
        });
      } catch (auditErr) {
        console.error("[forgot-password] 失败审计写入异常（不阻断响应）:", auditErr);
      }
      return NextResponse.json({
        success: true,
        message: "如果该邮箱已注册，您将收到重置密码邮件",
      });
    }

    return NextResponse.json({
      success: true,
      message: "如果该邮箱已注册，您将收到重置密码邮件",
    });
  } catch (error) {
    console.error("Forgot Password API error:", error);
    return NextResponse.json({ error: "请求失败，请稍后重试" }, { status: 500 });
  }
}
