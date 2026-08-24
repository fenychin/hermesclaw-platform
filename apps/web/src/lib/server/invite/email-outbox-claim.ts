/**
 * Email Outbox Claim — Stage 1 P1
 *
 * 三域归属：Hermes / Governance
 *
 * 原子认领 InviteEmailOutbox 的 PENDING → DISPATCHING 状态，
 * 使用 PostgreSQL FOR UPDATE SKIP LOCKED。
 * 同时接管 DISPATCHING 但 lease 超时的 row（claim timeout 兜底）。
 *
 * 实现模式镜像 outbox-claim.ts（针对 InviteOnboardingOutbox），
 * 但作用于独立表 InviteEmailOutbox。
 */

import { prisma } from "@/lib/prisma"
import {
  OUTBOX_DISPATCHING_LEASE_TIMEOUT_MS,
  EMAIL_OUTBOX_CRON_BATCH_LIMIT,
} from "@orrix/agent-os/event-contracts"

export interface ClaimedEmailOutbox {
  outboxId: string
  workspaceId: string
  campaignId: string
  tokenId: string
  taskId: string
  recipientFingerprint: string
  recipientEncrypted: string
  redeemUrlEncrypted: string | null
  attemptCount: number
  idempotencyKey: string
}

/**
 * 抢占 email outbox 行：条件 UPDATE WHERE status IN (PENDING, DISPATCHING-but-lease-timeout)
 *
 * @param workerId 抢占方标识（CRON_SECRET 持有者 ID 或 hostname）
 * @returns 本次 tick 抢占的 email outbox 列表（0..EMAIL_OUTBOX_CRON_BATCH_LIMIT）
 */
export async function claimPendingEmailOutboxes(
  workerId: string,
): Promise<ClaimedEmailOutbox[]> {
  const leaseCutoff = new Date(Date.now() - OUTBOX_DISPATCHING_LEASE_TIMEOUT_MS)
  const now = new Date()

  // 使用原生 SQL 实现 FOR UPDATE SKIP LOCKED；
  // Prisma client API 不直接暴露该子句，必须走 $queryRaw。
  const result = await prisma.$transaction(async (tx) => {
    // 候选 ID 列表：PENDING / DISPATCHING 超时
    const candidates = await tx.$queryRaw<
      Array<{ outboxId: string }>
    >`
      SELECT "outboxId"
      FROM "InviteEmailOutbox"
      WHERE (
        ("status" = 'PENDING' AND ("nextRetryAt" IS NULL OR "nextRetryAt" <= ${now}))
        OR ("status" = 'DISPATCHING' AND "claimedAt" IS NOT NULL AND "claimedAt" <= ${leaseCutoff})
      )
      ORDER BY "createdAt" ASC
      LIMIT ${EMAIL_OUTBOX_CRON_BATCH_LIMIT}
      FOR UPDATE SKIP LOCKED
    `

    if (candidates.length === 0) return []

    const candidateIds = candidates.map((c) => c.outboxId)

    // 原子抢占：UPDATE status=PENDING/DISPATCHING-timeout → DISPATCHING
    const updated = await tx.inviteEmailOutbox.updateMany({
      where: {
        outboxId: { in: candidateIds },
        OR: [
          { status: "PENDING" },
          {
            status: "DISPATCHING",
            claimedAt: { lte: leaseCutoff },
          },
        ],
      },
      data: {
        status: "DISPATCHING",
        claimedAt: now,
        claimedBy: workerId,
      },
    })

    if (updated.count === 0) return []

    // attemptCount++ 独立做
    for (const id of candidateIds) {
      await tx.inviteEmailOutbox.update({
        where: { outboxId: id },
        data: { attemptCount: { increment: 1 } },
      })
    }

    // 取抢占成功的完整行（in same transaction）
    const rows = await tx.inviteEmailOutbox.findMany({
      where: {
        outboxId: { in: candidateIds },
        status: "DISPATCHING",
        claimedBy: workerId,
      },
      select: {
        outboxId: true,
        workspaceId: true,
        campaignId: true,
        tokenId: true,
        taskId: true,
        recipientFingerprint: true,
        recipientEncrypted: true,
        redeemUrlEncrypted: true,
        attemptCount: true,
        idempotencyKey: true,
      },
    })

    return rows
  })

  return result as ClaimedEmailOutbox[]
}
