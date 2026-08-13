/**
 * GET /api/governance/invite-campaigns/[campaignId]/email-deliveries
 *
 * 三域归属：Hermes / Governance
 *
 * 返回 Campaign 的 InviteEmailOutbox 投递状态汇总。
 * 用于 Campaign Detail 页面的邮件投递面板。
 */

import { NextResponse } from "next/server"
import type { RouteContext } from "@/lib/server/api-handler"
import { prisma } from "@/lib/prisma"
import { withRBAC } from "@/lib/server/api-handler"

export const GET = withRBAC(
  async (
    request: Request,
    ctx,
    routeContext: RouteContext<{ campaignId: string }>,
  ) => {
    const { campaignId } = await routeContext.params
    const workspaceId = ctx.workspaceId

    // 汇总统计
    const [total, pending, dispatching, dispatched, completed, failed] =
      await Promise.all([
        prisma.inviteEmailOutbox.count({ where: { campaignId, workspaceId } }),
        prisma.inviteEmailOutbox.count({ where: { campaignId, workspaceId, status: "PENDING" } }),
        prisma.inviteEmailOutbox.count({ where: { campaignId, workspaceId, status: "DISPATCHING" } }),
        prisma.inviteEmailOutbox.count({ where: { campaignId, workspaceId, status: "DISPATCHED" } }),
        prisma.inviteEmailOutbox.count({ where: { campaignId, workspaceId, status: "COMPLETED" } }),
        prisma.inviteEmailOutbox.count({ where: { campaignId, workspaceId, status: "FAILED" } }),
      ])

    // 最近投递时间
    const lastDispatched = await prisma.inviteEmailOutbox.findFirst({
      where: { campaignId, workspaceId, dispatchedAt: { not: null } },
      orderBy: { dispatchedAt: "desc" },
      select: { dispatchedAt: true },
    })

    // 列表（分页）
    const url = new URL(request.url)
    const page = Math.max(1, parseInt(url.searchParams.get("page") ?? "1"))
    const limit = Math.min(50, Math.max(1, parseInt(url.searchParams.get("limit") ?? "20")))
    const status = url.searchParams.get("status") ?? undefined

    const where: Record<string, unknown> = { campaignId, workspaceId }
    if (status) where.status = status

    const deliveries = await prisma.inviteEmailOutbox.findMany({
      where: where as any,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
      select: {
        outboxId: true,
        tokenId: true,
        recipientFingerprint: true,
        status: true,
        attemptCount: true,
        dispatchedAt: true,
        completedAt: true,
        nextRetryAt: true,
        failureReason: true,
        emailSendId: true,
        receiptId: true,
        createdAt: true,
      },
    })

    return NextResponse.json(
      {
        success: true,
        campaignId,
        summary: {
          total,
          pending,
          dispatching,
          dispatched,
          completed,
          failed,
          lastDispatchedAt: lastDispatched?.dispatchedAt?.toISOString() ?? null,
        },
        deliveries: deliveries.map((d: { dispatchedAt: Date | null; completedAt: Date | null; nextRetryAt: Date | null; createdAt: Date; outboxId: string; tokenId: string; recipientFingerprint: string; status: string; attemptCount: number; failureReason: string | null; emailSendId: string | null; receiptId: string | null }) => ({
          ...d,
          dispatchedAt: d.dispatchedAt?.toISOString() ?? null,
          completedAt: d.completedAt?.toISOString() ?? null,
          nextRetryAt: d.nextRetryAt?.toISOString() ?? null,
          createdAt: d.createdAt.toISOString(),
        })),
        pagination: { page, limit },
      },
      { status: 200 },
    )
  },
  "VIEWER",
)
