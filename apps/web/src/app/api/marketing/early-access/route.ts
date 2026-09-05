// Domain: Governance / Marketing
// Input Contract: POST { email, company?, useCase? }
// Output Contract:
//   201 { ok: true, status: "PENDING" | "ALREADY_APPLIED" }
//   422 { error: string }
//   400 { error: string }
//   429 { error: string }  // rate limited
//
// 数据闭环：申请写入 WaitlistEntry → 管理员在 /invite-campaigns/applications 审批
//   - APPROVED → 自动创建 single-recipient InviteCampaign + 签发 InviteToken + 邮件投递
//   - REJECTED → 仅记录原因
//
// 安全约束：
//   - email 规范化后写入（trim + toLowerCase）
//   - 同邮箱不可重复申请（唯一索引），重复申请返回 ALREADY_APPLIED
//   - 速率限制：每 IP 每分钟 3 次（防批量申请）
//   - 不暴露内部 entryId 给前端

import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { rateLimitDistributed, getClientIp } from '@/lib/rate-limit'
import { fingerprintEmail } from '@/lib/server/invite/token-hash'
import { normalizeEmail } from '@orrix/agent-os/event-contracts'
import { emailOrPhoneSchema, isPhone, accountIdLabel } from '@/lib/account-id'
import { SYSTEM_WORKSPACE_ID } from '@/lib/server/system-workspace'

const BodySchema = z.object({
  // 兼容邮箱或手机号
  email: emailOrPhoneSchema('请输入有效的邮箱或手机号'),
  company: z.string().max(120).optional(),
  useCase: z.string().max(500).optional(),
})

function maskEmail(email: string): string {
  // 手机号格式：直接掩码中间 4 位
  if (isPhone(email)) {
    return email.slice(0, 3) + '****' + email.slice(-4)
  }
  // 邮箱格式：掩码 local 部分
  const [local, domain] = email.split('@')
  return `${local.slice(0, 2)}***@${domain}`
}

export async function POST(req: NextRequest) {
  // Rate limit: 每 IP 每分钟 3 次（防批量申请）
  // H-02/H-03 修复：使用 getClientIp 防 IP 伪造 + rateLimitDistributed 支持多实例
  const ip = getClientIp(req)
  if (!(await rateLimitDistributed(`early-access:${ip}`, 3, 60_000))) {
    return NextResponse.json(
      { error: '申请过于频繁，请稍后再试' },
      { status: 429 },
    )
  }

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: '请求格式错误' }, { status: 400 })
  }

  const parsed = BodySchema.safeParse(body)
  if (!parsed.success) {
    const message = parsed.error.issues?.[0]?.message ?? '参数错误'
    return NextResponse.json({ error: message }, { status: 422 })
  }

  const normalizedEmail = normalizeEmail(parsed.data.email)
  const emailFingerprint = fingerprintEmail(normalizedEmail)

  try {
    // CTA 入口申请（公开 API 无 workspace 上下文）统一归属系统工作区 ws-system
    // —— 平台级营销数据不进任何个人沙箱；管理员审批页联合查询 ws-system
    const ctaWorkspaceId = SYSTEM_WORKSPACE_ID

    // Upsert：同 workspace 同邮箱已申请 → 返回 ALREADY_APPLIED（不更新原申请内容，避免覆盖审批状态）
    const existing = await prisma.waitlistEntry.findUnique({
      where: { workspaceId_email: { workspaceId: ctaWorkspaceId, email: normalizedEmail } },
      select: { id: true, status: true },
    })

    if (existing) {
      // 已审批通过的申请不提示"已申请"，引导用户查收邮件
      if (existing.status === 'APPROVED') {
        return NextResponse.json(
          { ok: true, status: 'APPROVED', message: '您的申请已通过，请查收邀约邮件' },
          { status: 200 },
        )
      }
      if (existing.status === 'REJECTED') {
        return NextResponse.json(
          { ok: false, error: '您的申请未通过审核，如有疑问请联系管理员' },
          { status: 403 },
        )
      }
      // PENDING：返回 ALREADY_APPLIED
      return NextResponse.json(
        { ok: true, status: 'ALREADY_APPLIED', message: '已收到您的申请，正在审核中' },
        { status: 200 },
      )
    }

    await prisma.waitlistEntry.create({
      data: {
        workspaceId: ctaWorkspaceId,
        email: normalizedEmail,
        emailFingerprint,
        company: parsed.data.company?.trim() || null,
        useCase: parsed.data.useCase?.trim() || null,
        status: 'PENDING',
        source: 'CTA',
      },
    })

    // 审计日志（不阻断主流程）
    console.info(
      JSON.stringify({
        event: 'marketing.waitlist.applied',
        maskedEmail: maskEmail(normalizedEmail),
        timestamp: new Date().toISOString(),
        auditTraceId: `waitlist-${Date.now()}`,
      }),
    )

    return NextResponse.json(
      { ok: true, status: 'PENDING', message: '申请已提交，等待管理员审核' },
      { status: 201 },
    )
  } catch (err) {
    console.error('[early-access] persist failed:', err)
    return NextResponse.json(
      { error: '申请提交失败，请稍后重试' },
      { status: 500 },
    )
  }
}

export async function GET() {
  return NextResponse.json({ error: 'Method Not Allowed' }, { status: 405 })
}
