/**
 * GET /api/governance/waitlist
 *
 * 三域归属：Hermes / Governance
 *
 * 列出 WaitlistEntry（管理员审批页面用）
 *   - 默认返回 status=PENDING 的申请
 *   - 支持 ?status=ALL 返回所有
 *   - 不返回 emailFingerprint（仅审计用）
 *
 * RBAC：ADMIN+
 */
import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { withRBAC } from "@/lib/server/api-handler"
import { fingerprintEmail } from "@/lib/server/invite/token-hash"
import { normalizeEmail } from "@orrix/agent-os/event-contracts"
import { emailOrPhoneSchema } from "@/lib/account-id"
import { rateLimitDistributed } from "@/lib/rate-limit"
import { SYSTEM_WORKSPACE_ID } from "@/lib/server/system-workspace"

export const GET = withRBAC(
  async (request, ctx) => {
    const nextReq = request as unknown as NextRequest
    const statusFilter = nextReq.nextUrl.searchParams.get("status") || "PENDING"
    const workspaceId = ctx.workspaceId

    if (!workspaceId) {
      return NextResponse.json(
        { success: false, error: "NO_WORKSPACE", message: "缺少 workspace 上下文" },
        { status: 400 },
      )
    }

    // C-03 修复：严格按 workspaceId 隔离；公开 CTA 申请（无 workspace 上下文）
    // 归属系统工作区 ws-system，此处联合返回供管理员审批
    const where = statusFilter === "ALL"
      ? { workspaceId: { in: [workspaceId, SYSTEM_WORKSPACE_ID] } }
      : { workspaceId: { in: [workspaceId, SYSTEM_WORKSPACE_ID] }, status: statusFilter }

    const entries = await prisma.waitlistEntry.findMany({
      where,
      orderBy: { appliedAt: "desc" },
      select: {
        id: true,
        email: true,
        company: true,
        useCase: true,
        status: true,
        source: true,
        appliedAt: true,
        reviewedAt: true,
        reviewerId: true,
        rejectReason: true,
        approvedCampaignId: true,
      },
      take: 200, // 防御性上限
    })

    return NextResponse.json({ success: true, entries })
  },
  "ADMIN",
  // 2026-10-24 修复：候补名单管理（申请/审批队列）仅全局管理员可用
  { requireGlobalAdmin: true },
)

/**
 * POST /api/governance/waitlist
 *
 * 管理员手动创建 WaitlistEntry（邀请闭环入口）
 *   - body: { email, company?, useCase? }
 *   - 同邮箱已存在且仍 PENDING → 幂等返回
 *   - 同邮箱已存在但 APPROVED/REJECTED → 409
 *
 * RBAC：ADMIN+
 */
const createSchema = z.object({
  // 兼容邮箱或手机号（手机号作为账号标识，后期落地真实手机验证码登录）
  email: emailOrPhoneSchema("请输入有效的邮箱或手机号"),
  company: z.string().optional(),
  useCase: z.string().optional(),
})

export const POST = withRBAC(
  async (request, ctx) => {
    // M-04 修复：管理员操作速率限制（每用户每分钟 20 次）
    if (ctx.userId && !(await rateLimitDistributed(`governance:waitlist:${ctx.userId}`, 20, 60_000))) {
      return NextResponse.json(
        { success: false, error: "RATE_LIMITED", message: "操作过于频繁，请稍后再试" },
        { status: 429 },
      )
    }

    const body = await request.json().catch(() => ({}))
    const validation = createSchema.safeParse(body)
    if (!validation.success) {
      return NextResponse.json(
        { success: false, error: "INVALID_INPUT", message: validation.error.issues[0]?.message || "输入校验失败" },
        { status: 400 },
      )
    }

    const workspaceId = ctx.workspaceId
    if (!workspaceId) {
      return NextResponse.json(
        { success: false, error: "NO_WORKSPACE", message: "缺少 workspace 上下文" },
        { status: 400 },
      )
    }

    const normalizedEmail = normalizeEmail(validation.data.email)
    const fp = fingerprintEmail(normalizedEmail)

    // C-03 修复：幂等检查按 workspaceId + email 复合唯一键
    const existing = await prisma.waitlistEntry.findUnique({
      where: { workspaceId_email: { workspaceId, email: normalizedEmail } },
      select: { id: true, status: true },
    })
    if (existing) {
      if (existing.status === "PENDING") {
        return NextResponse.json({
          success: true,
          idempotent: true,
          entryId: existing.id,
          message: "该邮箱已有待审批申请",
        })
      }
      return NextResponse.json(
        { success: false, error: "EMAIL_ALREADY_PROCESSED", message: `该邮箱已${existing.status === "APPROVED" ? "通过" : "拒绝"}审批` },
        { status: 409 },
      )
    }

    const entry = await prisma.waitlistEntry.create({
      data: {
        workspaceId,
        email: normalizedEmail,
        emailFingerprint: fp,
        company: validation.data.company || null,
        useCase: validation.data.useCase || null,
        status: "PENDING",
        source: "admin-manual",
      },
    })

    return NextResponse.json({ success: true, entryId: entry.id, email: normalizedEmail })
  },
  "ADMIN",
  // 2026-10-24 修复：候补名单管理（申请/审批队列）仅全局管理员可用
  { requireGlobalAdmin: true },
)
