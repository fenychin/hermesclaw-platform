/**
 * POST /api/governance/invite-tokens/[tokenId]/redeem-url
 *
 * 三域归属：Hermes / Governance
 *
 * 重新取回 InviteToken 的 redeemUrl（Stage 1 P1.x）。
 *
 * 适用场景：
 *   邀约创建成功时 redeemUrl 仅一次性回显给前端，业务方反馈
 *   "邀请链接找不到，不符合分享需要"。授权人可随时通过本接口
 *   重新取回用于分享/补发。
 *
 * P3-S5 安全加固（docs/invite-governance-closure-hardening.md §4）：
 *   GET → POST。GET 请求易被浏览器缓存 / 代理日志 / 浏览器历史记录
 *   留下含 rawToken 的完整 URL 引用痕迹；POST 无此问题，且语义上
 *   resurface 本就是「有副作用的取回」（限流计数 + 审计留痕）。
 *   前端当前无调用方（勘察确认），迁移零破坏。
 *
 * 安全约束：
 *   - RBAC：ADMIN+ （与创建邀约对齐）
 *   - 跨 workspace 隔离：token 所属 campaign.workspaceId 必须 === ctx.workspaceId
 *   - 状态门禁：token.status 必须 === 'ISSUED'（REDEEMED/EXPIRED/REVOKED 一律拒绝）
 *   - 时间门禁：token.expiresAt > now 且 campaign.status === 'ACTIVE'
 *   - 加密门禁：rawTokenEncrypted 必须存在（null → 创建时尚未启用加密存储的旧记录）
 *   - 限流：管理员 10 次/小时 + 单 token 3 次/小时（M-03）
 *   - 每次取回必写 AuditLog（action=INVITE_TOKEN_RESURFACE，
 *     detail 包含 tokenId+campaignId+reason）
 *   - 仅返回 redeemUrl + 关键元数据，不返回 email 明文 / rawToken
 *
 * 失败码：
 *   401 AUTH_REQUIRED / 403 RBAC_DENIED / 404 TOKEN_NOT_FOUND
 *   410 TOKEN_NOT_RESURFACABLE（旧记录 / 已失效 / 加密字段缺失）
 *   409 CAMPAIGN_NOT_ACTIVE / 410 TOKEN_EXPIRED / 429 RATE_LIMITED
 */

import { NextRequest, NextResponse } from "next/server"
import {
  withRBAC,
  type RouteContext,
} from "@/lib/server/api-handler"
import { prisma } from "@/lib/prisma"
import { decryptRecipient } from "@/lib/server/invite/recipient-crypto"
import { AuditAction } from "@orrix/agent-os/event-contracts"
// P0-E.6 修复：统一审计入口（替代 prisma.auditLog.create 直写）
import { writeAuditLog, createAuditEntry, updateAuditEntry } from "@/lib/server/audit"
// M-03 修复：resurface 操作速率限制
import { rateLimitDistributed } from "@/lib/rate-limit"

// M-03 修复：resurface 操作限额配置
const RESURFACE_PER_ADMIN_PER_HOUR = 10 // 每管理员每小时最多 10 次
const RESURFACE_PER_TOKEN_PER_HOUR = 3 // 同一 token 每小时最多 3 次（防反复解密提取）

function getBaseUrl(req: NextRequest): string {
  if (process.env.NEXT_PUBLIC_BASE_URL) return process.env.NEXT_PUBLIC_BASE_URL
  const u = new URL(req.url)
  return `${u.protocol}//${u.host}`
}

function buildRedeemUrl(baseUrl: string, rawToken: string): string {
  return `${baseUrl}/invite/redeem?token=${encodeURIComponent(rawToken)}`
}

// P3-S5：GET → POST（详见文件头注释）
export const POST = withRBAC(
  async (
    request,
    ctx,
    routeContext: RouteContext<{ tokenId: string }>,
  ) => {
    const actor = ctx.userId ?? "system"
    const { tokenId } = await routeContext.params
    if (!tokenId) {
      return NextResponse.json(
        {
          success: false,
          error: "INVALID_INPUT",
          message: "缺少 tokenId 路径参数",
        },
        { status: 400 },
      )
    }

    // M-03 修复：每管理员每小时最多 10 次 resurface（防滥用反复解密提取 rawToken）
    if (
      ctx.userId &&
      !(await rateLimitDistributed(
        `governance:redeem-url:admin:${ctx.userId}`,
        RESURFACE_PER_ADMIN_PER_HOUR,
        3600_000,
      ))
    ) {
      return NextResponse.json(
        {
          success: false,
          error: "RATE_LIMITED",
          message: "resurface 操作过于频繁，请 1 小时后再试",
        },
        { status: 429 },
      )
    }

    // M-03 修复：同一 token 每小时最多 3 次 resurface（防止反复解密同一凭证）
    if (
      !(await rateLimitDistributed(
        `governance:redeem-url:token:${tokenId}`,
        RESURFACE_PER_TOKEN_PER_HOUR,
        3600_000,
      ))
    ) {
      await writeResurfaceAudit({
        actor,
        workspaceId: ctx.workspaceId,
        tokenId,
        campaignId: "unknown",
        reason: "denied_token_rate_limited",
      })
      return NextResponse.json(
        {
          success: false,
          error: "TOKEN_RATE_LIMITED",
          message: "该凭证的取回次数已达上限，请 1 小时后再试",
        },
        { status: 429 },
      )
    }

    const tokenRow = await prisma.inviteToken.findUnique({
      where: { tokenId },
      include: {
        campaign: {
          select: {
            campaignId: true,
            workspaceId: true,
            status: true,
            expiresAt: true,
          },
        },
      },
    })

    // 跨 workspace 隔离：未找到 或 workspaceId 不匹配都视作 404，避免枚举
    if (!tokenRow || tokenRow.campaign.workspaceId !== ctx.workspaceId) {
      return NextResponse.json(
        {
          success: false,
          error: "TOKEN_NOT_FOUND",
          message: "凭证不存在或不属于当前工作空间",
        },
        { status: 404 },
      )
    }

    // 状态门禁
    if (tokenRow.status !== "ISSUED") {
      await writeResurfaceAudit({
        actor,
        workspaceId: ctx.workspaceId,
        tokenId,
        campaignId: tokenRow.campaign.campaignId,
        reason: `denied_token_status_${tokenRow.status.toLowerCase()}`,
      })
      return NextResponse.json(
        {
          success: false,
          error: "TOKEN_NOT_RESURFACABLE",
          message: `凭证状态为 ${tokenRow.status}，无法重新取回链接`,
        },
        { status: 410 },
      )
    }

    // 加密字段缺失（创建时尚未启用加密存储的旧记录）
    if (!tokenRow.rawTokenEncrypted) {
      await writeResurfaceAudit({
        actor,
        workspaceId: ctx.workspaceId,
        tokenId,
        campaignId: tokenRow.campaign.campaignId,
        reason: "denied_no_encrypted_blob",
      })
      return NextResponse.json(
        {
          success: false,
          error: "TOKEN_NOT_RESURFACABLE",
          message: "此凭证创建时未启用加密存储，链接无法重新取回",
        },
        { status: 410 },
      )
    }

    // 时间门禁：token 过期
    if (tokenRow.expiresAt.getTime() <= Date.now()) {
      await writeResurfaceAudit({
        actor,
        workspaceId: ctx.workspaceId,
        tokenId,
        campaignId: tokenRow.campaign.campaignId,
        reason: "denied_token_expired",
      })
      return NextResponse.json(
        {
          success: false,
          error: "TOKEN_EXPIRED",
          message: "凭证已过期，无法重新取回链接",
        },
        { status: 410 },
      )
    }

    // 状态门禁：campaign 非 ACTIVE
    if (tokenRow.campaign.status !== "ACTIVE") {
      await writeResurfaceAudit({
        actor,
        workspaceId: ctx.workspaceId,
        tokenId,
        campaignId: tokenRow.campaign.campaignId,
        reason: "denied_campaign_not_active",
      })
      return NextResponse.json(
        {
          success: false,
          error: "CAMPAIGN_NOT_ACTIVE",
          message: "邀约已关闭/过期/驳回，无法重新取回链接",
        },
        { status: 409 },
      )
    }

    // 解密 + 构造 redeemUrl
    let rawToken: string
    try {
      rawToken = decryptRecipient(tokenRow.rawTokenEncrypted)
    } catch (e) {
      // 解密失败通常意味着 key 错配 / 数据被篡改 — 视为不可恢复
      await writeResurfaceAudit({
        actor,
        workspaceId: ctx.workspaceId,
        tokenId,
        campaignId: tokenRow.campaign.campaignId,
        reason: "denied_decrypt_failed",
      })
      return NextResponse.json(
        {
          success: false,
          error: "TOKEN_NOT_RESURFACABLE",
          message: "凭证加密数据不可解密，链接无法重新取回",
        },
        { status: 410 },
      )
    }

    const baseUrl = getBaseUrl(request as unknown as NextRequest)
    const redeemUrl = buildRedeemUrl(baseUrl, rawToken)

    // 成功：写 audit 留痕
    await writeResurfaceAudit({
      actor,
      workspaceId: ctx.workspaceId,
      tokenId,
      campaignId: tokenRow.campaign.campaignId,
      reason: "resurface_success",
    })

    return NextResponse.json(
      {
        success: true,
        tokenId,
        campaignId: tokenRow.campaign.campaignId,
        emailFingerprint: tokenRow.emailFingerprint,
        expiresAt: tokenRow.expiresAt.toISOString(),
        redeemUrl,
      },
      { status: 200 },
    )
  },
  "ADMIN",
)

async function writeResurfaceAudit(args: {
  actor: string
  workspaceId: string
  tokenId: string
  campaignId: string
  reason: string
}) {
  // P0-E.6 修复：按 reason 分支 — resurface_success → writeAuditLog；其他 → createAuditEntry+updateAuditEntry
  const isSuccess = args.reason === "resurface_success"
  const contextSnapshot = {
    campaignId: args.campaignId,
    reason: args.reason,
    op: "resurface_redeem_url",
  }
  try {
    if (isSuccess) {
      await writeAuditLog({
        workspaceId: args.workspaceId,
        actor: args.actor,
        action: AuditAction.INVITE_TOKEN_RESURFACE,
        targetType: "InviteToken",
        targetId: args.tokenId,
        detail: `重新取回 redeemUrl: reason=${args.reason}`,
        riskLevel: "medium",
        triggeredBy: "user",
        contextSnapshot,
      })
    } else {
      const _entry = await createAuditEntry({
        workspaceId: args.workspaceId,
        actor: args.actor,
        action: AuditAction.INVITE_TOKEN_RESURFACE,
        targetType: "InviteToken",
        targetId: args.tokenId,
        detail: `重新取回 redeemUrl: reason=${args.reason}`,
        riskLevel: "medium",
        triggeredBy: "user",
        contextSnapshot,
      })
      await updateAuditEntry({
        auditId: _entry.auditId,
        status: "failed",
      })
    }
  } catch (err) {
    // 审计失败不阻断主流程，但需日志告警
    console.error("[resurface-redeem-url] audit write failed", err)
  }
}
