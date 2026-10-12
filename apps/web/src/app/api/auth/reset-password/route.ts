/**
 * Reset Password API — 使用 token 重置密码
 * Phase 2: 新增端点
 *
 * P3 修复：
 *   - N-08: 移除 email 参数依赖（通过 token → userId → user 关联）
 *   - N-10: 密码更新与 token 标记事务化 + 条件 UPDATE 防并发竞态
 *   - N-11: 添加审计日志（高风险操作必须可溯源）
 *   - N-14: 统一 bcrypt salt rounds 从环境变量读取
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { rateLimitDistributed, getClientIp } from "@/lib/rate-limit";
import { hashToken } from "@/lib/server/invite/token-hash";
import { passwordSchema } from "@/lib/password-policy";
import { writeAuditLog } from "@/lib/server/audit";
import { SYSTEM_WORKSPACE_ID } from "@/lib/server/system-workspace";
import bcrypt from "bcryptjs";
import { z } from "zod";

const resetPasswordSchema = z
  .object({
    token: z.string().min(1),
    // P3 N-08 修复：email 字段改为可选（resetUrl 已移除 email 参数）
    // —— 仍接受带 email 的旧链接以保持向后兼容
    email: z.string().email().optional(),
    password: passwordSchema,
    confirmPassword: z.string(),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: "两次输入的密码不一致",
    path: ["confirmPassword"],
  });

export async function POST(req: NextRequest) {
  try {
    // Rate limit
    // H-02/H-03 修复：使用 getClientIp 防 IP 伪造 + rateLimitDistributed 支持多实例
    const ip = getClientIp(req);
    if (!(await rateLimitDistributed(`reset-password:${ip}`, 3, 60_000))) {
      return NextResponse.json({ error: "请求过于频繁，请稍后重试" }, { status: 429 });
    }

    const body = await req.json();
    const validation = resetPasswordSchema.safeParse(body);
    if (!validation.success) {
      const firstError = validation.error.issues[0]?.message || "输入校验失败";
      return NextResponse.json({ error: firstError }, { status: 400 });
    }

    const { token: rawToken, password } = validation.data;

    // H-07 修复：对用户提交的 rawToken 做 hash 后再比对
    const tokenHash = hashToken(rawToken);

    // 查找有效 token
    const resetToken = await prisma.passwordResetToken.findUnique({
      where: { token: tokenHash },
    });

    if (!resetToken || resetToken.usedAt || resetToken.expiresAt < new Date()) {
      return NextResponse.json({
        error: "重置链接已过期或已使用，请重新申请",
      }, { status: 400 });
    }

    // P3 N-08 修复：通过 token.userId 查询用户（不依赖 email 参数）
    const user = await prisma.user.findUnique({
      where: { id: resetToken.userId },
      select: { id: true, email: true },
    });
    if (!user) {
      return NextResponse.json({
        error: "重置链接已过期或已使用，请重新申请",
      }, { status: 400 });
    }

    // P3 N-14 修复：统一 bcrypt salt rounds 从环境变量读取
    const saltRounds = parseInt(process.env.BCRYPT_SALT_ROUNDS || "10", 10);
    const hashedPassword = await bcrypt.hash(password, saltRounds);

    // P3 N-10 修复：密码更新与 token 标记包裹在事务中 + 条件 UPDATE 防并发
    // —— 原操作非原子：密码更新成功后若 token 标记失败，token 仍可被再次使用
    // —— 条件 UPDATE（usedAt: null）确保并发请求只有一个能成功
    try {
      const result = await prisma.$transaction(async (tx) => {
        // 条件 UPDATE 抢占 token：仅当 usedAt 仍为 null 时才标记为已使用
        const claim = await tx.passwordResetToken.updateMany({
          where: { id: resetToken.id, usedAt: null },
          data: { usedAt: new Date() },
        });
        if (claim.count === 0) {
          // 并发竞争失败 —— token 已被其他请求使用
          return { kind: "race-lost" as const };
        }
        // 更新密码
        await tx.user.update({
          where: { id: user.id },
          data: { password: hashedPassword },
        });
        // I-P1-3 修复：session 失效纳入事务内，避免密码更新成功但 session 失效失败的安全窗口
        // —— 原事务外执行，若 session 删除失败，旧密码的 session 仍可登录，形成安全漏洞
        await tx.session.deleteMany({ where: { userId: user.id } });
        return { kind: "success" as const };
      });

      if (result.kind === "race-lost") {
        return NextResponse.json({
          error: "重置链接已使用，请重新申请",
        }, { status: 400 });
      }
    } catch (txErr) {
      console.error("[reset-password] 事务失败:", txErr);
      return NextResponse.json({ error: "重置密码失败，请稍后重试" }, { status: 500 });
    }

    // P3 N-11 修复：添加审计日志（重置密码是高风险操作，必须可溯源）
    try {
      await writeAuditLog({
        actor: user.email || user.id,
        action: "password.reset",
        targetType: "user",
        targetId: user.id,
        detail: "通过重置链接修改密码",
        workspaceId: SYSTEM_WORKSPACE_ID, // 公开端点无 workspace 上下文，审计落系统工作区
        riskLevel: "high",
        contextSnapshot: {
          userId: user.id,
          ip,
          userAgent: req.headers.get("user-agent") ?? undefined,
          method: "token_reset",
        },
      });
    } catch (auditErr) {
      console.error("[reset-password] 审计写入失败:", auditErr);
    }

    return NextResponse.json({
      success: true,
      message: "密码重置成功，请使用新密码登录",
    });
  } catch (error) {
    console.error("Reset Password API error:", error);
    return NextResponse.json({ error: "重置密码失败，请稍后重试" }, { status: 500 });
  }
}
