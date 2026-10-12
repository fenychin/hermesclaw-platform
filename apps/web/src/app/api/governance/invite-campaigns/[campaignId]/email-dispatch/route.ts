/**
 * POST /api/governance/invite-campaigns/[campaignId]/email-dispatch
 *
 * 三域归属：Hermes / Governance
 *
 * 手动触发 Campaign 的邮件批量投递。
 * 用于管理后台的"发送邀约邮件"按钮。
 *
 * 鉴权：ADMIN+
 * 安全：同一 campaign 的已发邮件不重复投递；
 *       对已有 COMPLETED outbox 的 token 跳过创建，
 *       仅补建 PENDING outbox（用于之前投递失败或未投递的 token）。
 *
 * 派发策略（Stage 1 P1.x 增量）：
 *   1) 创建 outbox（PENDING）后立即 best-effort 调用 emailConsumerTick 同步派发，
 *      让「触发邮件投递」按钮的点击对管理员可见（无需等待 cron tick）
 *   2) emailConsumerTick 内部已用 FOR UPDATE SKIP LOCKED 防并发，cron tick 与
 *      手动 tick 可共存
 *   3) 即便同步派发失败/超时，outbox 仍保留为 PENDING，由 cron 兜底
 */

import crypto from "node:crypto"
import { NextResponse, type NextRequest } from "next/server"
import type { RouteContext } from "@/lib/server/api-handler"
import { prisma } from "@/lib/prisma"
import { withRBAC } from "@/lib/server/api-handler"
import { fingerprintEmail } from "@/lib/server/invite/token-hash"
import { encryptRecipient } from "@/lib/server/invite/recipient-crypto"
import { emailConsumerTick } from "@/lib/server/invite/email-consumer"
// P0-E.8 修复：统一审计入口（替代 prisma.auditLog.create 直写）
import { writeAuditLog } from "@/lib/server/audit"
import { resolveInviteCampaignAccess } from "@/lib/server/invite/campaign-access"

function resolveBaseUrl(req: NextRequest | Request): string {
  if (process.env.NEXT_PUBLIC_BASE_URL) return process.env.NEXT_PUBLIC_BASE_URL
  const u = new URL(req.url)
  return `${u.protocol}//${u.host}`
}

export const POST = withRBAC(
  async (
    _request: Request,
    ctx,
    routeContext: RouteContext<{ campaignId: string }>,
  ) => {
    const { campaignId } = await routeContext.params
    const actor = ctx.userId ?? "system"

    // 校验 Campaign 存在并拥有访问权（支持 ADMIN 跨 workspace 管理审批邀约）
    const access = await resolveInviteCampaignAccess(campaignId, ctx)
    if (!access.ok) return access.response
    const campaign = access.campaign
    // outbox 归属 campaign 实际 workspace（跨 workspace 管理时非 ctx.workspaceId）
    const workspaceId = campaign.campaignWorkspaceId

    if (campaign.status !== "ACTIVE") {
      return NextResponse.json(
        { success: false, error: "CAMPAIGN_NOT_ACTIVE", message: `Campaign 状态为 ${campaign.status}，仅 ACTIVE 状态可触发邮件投递` },
        { status: 409 },
      )
    }

    // 查询所有 ISSUED 状态的 token，排除已有 COMPLETED outbox 的 token
    const tokens = await prisma.inviteToken.findMany({
      where: { campaignId, status: "ISSUED" },
      select: { tokenId: true, email: true },
    })

    // 获取已存在 COMPLETED outbox 的 tokenId 集合
    const completedOutboxTokenIds = new Set(
      (
        await prisma.inviteEmailOutbox.findMany({
          where: { campaignId, status: "COMPLETED" },
          select: { tokenId: true },
        })
      ).map((o) => o.tokenId),
    )

    // 需要补建 outbox 的 token（排除已有 COMPLETED 的）
    const tokensNeedingOutbox = tokens.filter(
      (t) => !completedOutboxTokenIds.has(t.tokenId),
    )

    if (tokensNeedingOutbox.length === 0) {
      return NextResponse.json(
        {
          success: true,
          campaignId,
          message: "所有 token 均已投递完成，无需补发。",
          stats: { newOutboxesCreated: 0, totalTokens: tokens.length },
        },
        { status: 200 },
      )
    }

    // 清理旧的 FAILED/CANCELLED outbox，避免 idempotencyKey 唯一约束冲突
    // —— 旧 outbox 可能因 key 未配置等原因失败，重试时需先清理
    await prisma.inviteEmailOutbox.deleteMany({
      where: {
        campaignId,
        tokenId: { in: tokensNeedingOutbox.map((t) => t.tokenId) },
        status: { in: ["FAILED", "CANCELLED"] },
      },
    })

    // 批量创建 PENDING outbox
    const now = new Date()
    const outboxData = tokensNeedingOutbox.map((token) => {
      const normalizedEmail = token.email.trim().toLowerCase()
      const fp = fingerprintEmail(normalizedEmail)
      return {
        outboxId: `email-${crypto.randomUUID()}`,
        workspaceId,
        campaignId,
        tokenId: token.tokenId,
        recipientFingerprint: fp,
        recipientEncrypted: encryptRecipient(normalizedEmail),
        taskId: `task-email-${crypto.randomUUID()}`,
        status: "PENDING" as const,
        attemptCount: 0,
        idempotencyKey: `invite-email:${campaignId}:${token.tokenId}`,
        createdAt: now,
        updatedAt: now,
      }
    })

    // 使用 createMany 批量写入
    await prisma.inviteEmailOutbox.createMany({
      data: outboxData,
    })

    // 写审计：手动触发
    // P0-E.8 修复：success 路径 → writeAuditLog
    await writeAuditLog({
      workspaceId,
      actor,
      action: "invite.email.dispatch.requested",
      targetType: "InviteCampaign",
      targetId: campaignId,
      detail: `手动触发邮件投递: campaignId=${campaignId}, name=${campaign.name}, 新创建 PENDING outbox=${outboxData.length}, 已存在 COMPLETED=${completedOutboxTokenIds.size}`,
      riskLevel: "medium",
      triggeredBy: "user",
      contextSnapshot: {
        campaignId,
        newOutboxesCreated: outboxData.length,
        completedOutboxes: completedOutboxTokenIds.size,
      },
    })

    // 立即 best-effort 派发一次（不阻塞响应；失败由 cron 兜底）
    let tickSummary = {
      attempted: false as boolean,
      claimed: 0,
      completed: 0,
      failed: 0,
      error: null as string | null,
    }
    try {
      const baseUrl = resolveBaseUrl(_request)
      const tick = await emailConsumerTick(
        `manual-${actor}-${Date.now()}`,
        baseUrl,
      )
      tickSummary = {
        attempted: true,
        claimed: tick.claimed,
        completed: tick.completed,
        failed: tick.failed,
        error: null,
      }
    } catch (e) {
      tickSummary = {
        attempted: true,
        claimed: 0,
        completed: 0,
        failed: 0,
        error: (e as Error).message,
      }
      console.error(
        "[email-dispatch] manual emailConsumerTick failed; cron will retry",
        e,
      )
    }

    return NextResponse.json(
      {
        success: true,
        campaignId,
        message: tickSummary.error
          ? `已创建 ${outboxData.length} 个 outbox；同步派发失败（${tickSummary.error}），将由 cron 兜底。`
          : tickSummary.claimed > 0
            ? `邮件投递已触发。本次同步派发：claim=${tickSummary.claimed}，完成=${tickSummary.completed}，失败=${tickSummary.failed}。`
            : `已为 ${outboxData.length} 个 token 创建 PENDING outbox，将在下一个 cron tick 派发。`,
        stats: {
          newOutboxesCreated: outboxData.length,
          totalTokens: tokens.length,
          completedOutboxes: completedOutboxTokenIds.size,
          tick: tickSummary,
        },
      },
      { status: 200 },
    )
  },
  "ADMIN",
  { requireGlobalAdmin: true },
)
