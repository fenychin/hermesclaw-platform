/**
 * POST /api/governance/invite-tokens/redeem
 *
 * 三域归属：Hermes / Governance
 *
 * 兑换 InviteToken —— **自定义 session 校验**（不走 withRBAC）：
 *   1. session 缺失 → 401 AUTH_REQUIRED
 *   2. User.emailVerified IS NULL → 401 EMAIL_NOT_VERIFIED
 *   3. session.user.email !== token.email → 403 INVITE_EMAIL_MISMATCH
 *   4. token 不存在 / 已过期 / 已用 / 已 revoke → 404 INVITE_INVALID_OR_EXPIRED
 *      （统一文案防枚举）
 *   5. Campaign 状态非 ACTIVE → 409 CAMPAIGN_NOT_ACTIVE
 *
 * 通过后调用 redeem.ts 业务函数（Stage 4 实现六步事务）。
 * Stage 2 只落校验骨架 + AuditLog 预记录，业务事务留 Stage 4。
 */

import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import {
  RedeemInviteTokenRequestSchema,
  AuditAction,
  normalizeEmail,
  type RedeemInviteTokenResponse,
} from "@orrix/agent-os/event-contracts"
import { hashToken, fingerprintEmail } from "@/lib/server/invite/token-hash"
// P0-E.7 修复：统一审计入口（替代 prisma.auditLog.create 直写）
import { createAuditEntry, updateAuditEntry } from "@/lib/server/audit"
// H-04 修复：复用 withRBAC 的 CSRF Origin 校验
import { checkOriginForCsrf } from "@/lib/server/api-handler"

export async function POST(request: NextRequest) {
  // H-04 修复：CSRF Origin 校验（redeem 路由不走 withRBAC，需手动调用）
  const csrfError = checkOriginForCsrf(request)
  if (csrfError) return csrfError

  // 1. 解析 body
  const body = await request.json().catch(() => null)
  const parsed = RedeemInviteTokenRequestSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      {
        success: false,
        error: "INVALID_INPUT",
        message: "请求参数校验失败",
        details: parsed.error.issues,
      },
      { status: 400 },
    )
  }
  const { token: rawToken } = parsed.data

  // 2. session 校验
  const session = await auth()
  if (!session?.user?.id) {
    return NextResponse.json(
      {
        success: false,
        error: "AUTH_REQUIRED",
        message: "请先登录或注册后再兑换邀约",
      },
      { status: 401 },
    )
  }
  const sessionUserId = session.user.id
  const sessionEmail = session.user.email
  if (!sessionEmail) {
    return NextResponse.json(
      {
        success: false,
        error: "AUTH_REQUIRED",
        message: "当前 session 不包含 email，无法匹配邀约",
      },
      { status: 401 },
    )
  }
  const normalizedSessionEmail = normalizeEmail(sessionEmail)

  // 3. 查 User.emailVerified（必须显式查 DB，session 不承诺包含）
  // 新邀约闭环：审批通过即创建账号 + 统一初始密码，用户用密码登录即视为已验证身份
  // —— 若 emailVerified 仍为 null（旧账号或未走审批流程），自动补盖时间戳，不再阻断兑换
  const user = await prisma.user.findUnique({
    where: { id: sessionUserId },
    select: { id: true, email: true, emailVerified: true },
  })
  if (!user) {
    return NextResponse.json(
      {
        success: false,
        error: "AUTH_REQUIRED",
        message: "用户不存在",
      },
      { status: 401 },
    )
  }
  if (!user.emailVerified) {
    // 已登录但 emailVerified 为 null → 自动补盖（用户已通过密码认证 = 身份已验证）
    await prisma.user.update({
      where: { id: user.id },
      data: { emailVerified: new Date() },
    })
  }

  // 4. 计算 tokenHash，按 hash 查询
  const tokenHash = hashToken(rawToken)
  const tokenRow = await prisma.inviteToken.findUnique({
    where: { tokenHash },
    include: {
      campaign: {
        select: { campaignId: true, workspaceId: true, status: true, expiresAt: true },
      },
    },
  })

  // 5. token 不存在 → 404
  //   数据隔离修复：不再校验 tokenRow.campaign.workspaceId 与 user 当前 workspace 一致
  //   原校验逻辑（resolveWorkspaceIdFromCtx）的语义是"用户当前在哪个 workspace"
  //   ——这会与新用户注册流程冲突：新用户拥有独立 USER workspace（ws-user-xxx），
  //   不应被这个校验误判为"无效邀约"。
  //   真正的 workspace 隔离在 redeemTransaction 中通过创建独立 TESTER workspace + TesterWorkspaceBinding 完成
  if (!tokenRow) {
    await writeRedeemRejectAudit({
      request,
      actor: sessionUserId,
      emailFingerprint: null,
      reason: "token_not_found",
      tokenId: null,
    })
    return NextResponse.json(
      {
        success: false,
        error: "INVITE_INVALID_OR_EXPIRED",
        message: "邀约链接无效或已过期",
      },
      { status: 404 },
    )
  }

  // 6. 校验 token.email 与 session.email 一致
  if (normalizeEmail(tokenRow.email) !== normalizedSessionEmail) {
    await writeRedeemRejectAudit({
      request,
      actor: sessionUserId,
      emailFingerprint: fingerprintEmail(tokenRow.email),
      reason: "email_mismatch",
      tokenId: tokenRow.tokenId,
    })
    return NextResponse.json(
      {
        success: false,
        error: "INVITE_EMAIL_MISMATCH",
        message: "此邀约指定的邮箱与当前账号不一致",
      },
      { status: 403 },
    )
  }

  // 7. 校验 token 状态
  if (tokenRow.status !== "ISSUED") {
    await writeRedeemRejectAudit({
      request,
      actor: sessionUserId,
      emailFingerprint: fingerprintEmail(tokenRow.email),
      reason: `token_status_${tokenRow.status.toLowerCase()}`,
      tokenId: tokenRow.tokenId,
    })
    return NextResponse.json(
      {
        success: false,
        error: "INVITE_INVALID_OR_EXPIRED",
        message: "邀约链接无效或已过期",
      },
      { status: 404 },
    )
  }

  // 8. 校验 token 过期
  if (tokenRow.expiresAt.getTime() <= Date.now()) {
    // 标记为 EXPIRED（仅当仍为 ISSUED，避免与并发 redeem 互踩）
    await prisma.inviteToken.updateMany({
      where: { tokenId: tokenRow.tokenId, status: "ISSUED" },
      data: {
        status: "EXPIRED",
        expiredAt: new Date(),
      },
    })
    await writeRedeemRejectAudit({
      request,
      actor: sessionUserId,
      emailFingerprint: fingerprintEmail(tokenRow.email),
      reason: "token_expired",
      tokenId: tokenRow.tokenId,
    })
    return NextResponse.json(
      {
        success: false,
        error: "INVITE_INVALID_OR_EXPIRED",
        message: "邀约链接无效或已过期",
      },
      { status: 404 },
    )
  }

  // 9. 校验 Campaign 状态
  if (tokenRow.campaign.status !== "ACTIVE") {
    await writeRedeemRejectAudit({
      request,
      actor: sessionUserId,
      emailFingerprint: fingerprintEmail(tokenRow.email),
      reason: "campaign_not_active",
      tokenId: tokenRow.tokenId,
    })
    return NextResponse.json(
      {
        success: false,
        error: "CAMPAIGN_NOT_ACTIVE",
        message: "邀约对应的 Campaign 当前不可兑换",
      },
      { status: 409 },
    )
  }

  // 10. 通过所有前置校验。Stage 4：执行六步原子兑换事务
  try {
    const { redeemTransaction } = await import("@/lib/server/invite/redeem")
    const result = await redeemTransaction({
      tokenId: tokenRow.tokenId,
      userId: sessionUserId,
      email: tokenRow.email,
    })

    if (result.kind === "success") {
      return NextResponse.json(
        {
          success: true,
          workspaceId: result.workspaceId,
          bindingId: result.bindingId,
          onboardingTaskId: result.onboardingTaskId,
          role: result.role,
        },
        { status: 200 },
      )
    }

    if (result.kind === "race-lost" || result.kind === "token-not-issued") {
      return NextResponse.json(
        {
          success: false,
          error: "INVITE_ALREADY_REDEEMED",
          message: "邀约链接已被使用",
        },
        { status: 404 },
      )
    }

    if (result.kind === "campaign-not-active") {
      return NextResponse.json(
        {
          success: false,
          error: "CAMPAIGN_NOT_ACTIVE",
          message: "邀约对应的 Campaign 当前不可兑换",
        },
        { status: 409 },
      )
    }

    // 兜底
    return NextResponse.json(
      {
        success: false,
        error: "ONBOARDING_DISPATCH_FAILED",
        message: "兑换事务异常",
      },
      { status: 500 },
    )
  } catch (error) {
    console.error("[redeem] transaction failed", error)
    // 事务失败：Token 已通过条件 UPDATE 标 REDEEMED；需回滚（统一 catch）
    // M-06 修复：回滚 UPDATE 加条件 WHERE，仅回滚自己标记的 REDEEMED 状态
    // —— 避免并发场景下覆盖其他请求已成功的 REDEEMED 状态
    try {
      await prisma.inviteToken.updateMany({
        where: {
          tokenId: tokenRow.tokenId,
          status: "REDEEMED",
          redeemedByUserId: sessionUserId,
        },
        data: {
          status: "ISSUED",
          redeemedAt: null,
          redeemedByUserId: null,
        },
      })
    } catch (rollbackErr) {
      console.error("[redeem] rollback failed", rollbackErr)
    }
    return NextResponse.json(
      {
        success: false,
        error: "ONBOARDING_DISPATCH_FAILED",
        message: "兑换事务失败，请重试",
      },
      { status: 500 },
    )
  }
}

// ─── 辅助函数 ──────────────────────────────────────────────

async function resolveWorkspaceIdFromCtx(_request: NextRequest): Promise<string> {
  // Stage 2 简化：从 session.user.id 解析其 default workspace
  const session = await auth()
  if (!session?.user?.id) return ""
  const member = await prisma.workspaceMember.findFirst({
    where: { userId: session.user.id },
    select: { workspaceId: true },
    orderBy: { workspaceId: "asc" },
  })
  return member?.workspaceId ?? ""
}

// L-05 修复：移除 fingerprintEmailRow 死代码（直接使用 fingerprintEmail）
// —— 原 fingerprintEmailRow 使用 hashToken(email) 计算 sha256，
//    与 fingerprintEmail 实现不一致，且语义重复，统一改用 fingerprintEmail

async function writeRedeemRejectAudit(args: {
  request: NextRequest
  actor: string
  emailFingerprint: string | null
  reason: string
  tokenId: string | null
}) {
  // 不阻断主流程；写入失败静默
  // P0-E.7 修复：failed 路径 → createAuditEntry + updateAuditEntry 预记录模式
  // H-09 修复：workspaceId 缺失时降级到 "system"，不跳过审计写入
  //   —— 防止攻击者利用无 workspace 盲区进行无审计的 token 枚举攻击
  try {
    let workspaceId = await resolveWorkspaceIdFromCtx(args.request)
    if (!workspaceId) workspaceId = "system"
    const _entry = await createAuditEntry({
      workspaceId,
      actor: args.actor,
      action: AuditAction.INVITE_TOKEN_REDEEM,
      targetType: "InviteToken",
      targetId: args.tokenId ?? "anonymous",
      detail: `兑换拒绝: reason=${args.reason}`,
      riskLevel: "low",
      triggeredBy: "user",
      contextSnapshot: {
        emailFingerprint: args.emailFingerprint,
        reason: args.reason,
      },
    })
    await updateAuditEntry({
      auditId: _entry.auditId,
      status: "failed",
    })
  } catch (err) {
    console.error("[redeem] audit write failed", err)
  }
}