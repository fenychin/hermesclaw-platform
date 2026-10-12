/**
 * POST /api/governance/users/reset-password
 *
 * 三域归属：Hermes / Governance
 *
 * 管理员急救入口：给指定账号邮箱发送一封密码重置邮件。
 *   - 场景：用户忘记密码且自助邮件链路异常时，管理员在邀约管理页一键补发
 *   - 行为：失效该用户所有未使用 token → 签发新 token（1 小时有效）→ 发送重置邮件
 *   - 安全：仅 ADMIN + 全局管理员；高风险操作写审计日志（actor 为管理员，可溯源）
 *
 * 2026-08-24 生产急救：配合 proxy.ts PUBLIC_PAGES 放行 /reset-password 修复邮件链接 307 问题
 */

import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { withRBAC } from "@/lib/server/api-handler"
import { sendPasswordResetEmail } from "@/lib/server/mail-service"
import { generateRawToken, hashToken } from "@/lib/server/invite/token-hash"
import { writeAuditLog } from "@/lib/server/audit"

const AdminResetPasswordSchema = z.object({
  email: z.string().email("请输入有效的邮箱地址"),
  confirm: z.boolean().optional(),
})

export const POST = withRBAC(
  async (request: Request, ctx) => {
    const actor = ctx.userId ?? "system"

    const body = await request.json().catch(() => null)
    const parsed = AdminResetPasswordSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: "INVALID_INPUT",
          message: parsed.error.issues[0]?.message || "请求参数校验失败",
        },
        { status: 400 },
      )
    }
    const { email } = parsed.data

    // 1. 查找用户
    const user = await prisma.user.findUnique({ where: { email } })
    if (!user) {
      return NextResponse.json(
        {
          success: false,
          error: "USER_NOT_FOUND",
          message: `账号 ${email} 不存在（可能尚未激活邀约）`,
        },
        { status: 404 },
      )
    }

    // 2. 失效该用户所有未使用 token（与 forgot-password 一致，防止多 token 扩大攻击窗口）
    await prisma.passwordResetToken.updateMany({
      where: { userId: user.id, usedAt: null },
      data: { usedAt: new Date() },
    })

    // 3. 签发新 token（1 小时有效，存储 hash）
    const rawToken = generateRawToken()
    const tokenHash = hashToken(rawToken)
    await prisma.passwordResetToken.create({
      data: {
        userId: user.id,
        token: tokenHash,
        expiresAt: new Date(Date.now() + 3600_000),
      },
    })

    // 4. 发送重置邮件（baseUrl 与 forgot-password 保持一致）
    const req = request as unknown as NextRequest
    const baseUrl = process.env.NEXT_PUBLIC_APP_URL || req.nextUrl.origin
    const resetUrl = `${baseUrl}/reset-password?token=${rawToken}`
    const sent = await sendPasswordResetEmail(email, resetUrl)

    if (!sent) {
      // 邮件发送失败必须显式告知管理员（与自助 forgot-password 的防枚举静默不同）
      return NextResponse.json(
        {
          success: false,
          error: "EMAIL_SEND_FAILED",
          message: `重置邮件发送失败，请检查邮件服务配置后重试`,
        },
        { status: 502 },
      )
    }

    // 5. 审计日志（高风险：管理员触发他人密码重置，必须可溯源）
    try {
      await writeAuditLog({
        actor,
        action: "password.admin_reset_trigger",
        targetType: "user",
        targetId: user.id,
        detail: `管理员为账号 ${email} 触发密码重置邮件`,
        workspaceId: ctx.workspaceId,
        riskLevel: "high",
        contextSnapshot: {
          targetEmail: email,
          targetUserId: user.id,
          method: "admin_trigger_reset_email",
        },
      })
    } catch (auditErr) {
      console.error("[admin reset-password] 审计写入失败:", auditErr)
    }

    return NextResponse.json({
      success: true,
      message: `重置邮件已发送至 ${email}，用户可在 1 小时内通过邮件链接设置新密码`,
    })
  },
  "ADMIN",
  { requireGlobalAdmin: true },
)
