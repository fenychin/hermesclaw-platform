/**
 * Outbox Claim —— Stage 4 P0
 *
 * 三域归属：Hermes / Governance
 *
 * 原子认领 PENDING → DISPATCHING 状态，使用 PostgreSQL FOR UPDATE SKIP LOCKED。
 * 同时接管 DISPATCHING 但 lease 超时的 row（claim timeout 兜底）。
 */

import { prisma } from "@/lib/prisma"
import {
  OUTBOX_DISPATCHING_LEASE_TIMEOUT_MS,
  OUTBOX_CRON_BATCH_LIMIT,
} from "@orrix/agent-os/event-contracts"

export interface ClaimedOutbox {
  outboxId: string
  workspaceId: string
  userId: string
  campaignId: string
  tokenId: string
  taskId: string
  attemptCount: number
  // P2 断点G/I 修复：traceId 用于端到端追溯，deadlineAt 用于绝对超时
  traceId: string | null
  deadlineAt: Date | null
}

/**
 * 抢占 outbox 行：条件 UPDATE WHERE status IN (PENDING, DISPATCHING-but-lease-timeout)
 *
 * @param workerId 抢占方标识（CRON_SECRET 持有者 ID 或 hostname）
 * @returns 本次 tick 抢占的 outbox 列表（0..OUTBOX_CRON_BATCH_LIMIT）
 */
export async function claimPendingOutboxes(
  workerId: string,
): Promise<ClaimedOutbox[]> {
  const leaseCutoff = new Date(Date.now() - OUTBOX_DISPATCHING_LEASE_TIMEOUT_MS)
  const now = new Date()

  // 使用原生 SQL 实现 FOR UPDATE SKIP LOCKED；
  //   Prisma client API 不直接暴露该子句，必须走 $queryRaw。
  //   步骤：1) SELECT FOR UPDATE SKIP LOCKED → 2) UPDATE 抢占 → 3) 返回更新结果
  //   整体走 prisma.$transaction，保证 SELECT + UPDATE 在同一事务。
  const result = await prisma.$transaction(async (tx) => {
    // 候选 ID 列表：PENDING / DISPATCHING 超时
    const candidates = await tx.$queryRaw<
      Array<{ outboxId: string }>
    >`
      SELECT "outboxId"
      FROM "InviteOnboardingOutbox"
      WHERE (
        ("status" = 'PENDING' AND ("nextRetryAt" IS NULL OR "nextRetryAt" <= ${now}))
        OR ("status" = 'DISPATCHING' AND "claimedAt" IS NOT NULL AND "claimedAt" <= ${leaseCutoff})
      )
      ORDER BY "createdAt" ASC
      LIMIT ${OUTBOX_CRON_BATCH_LIMIT}
      FOR UPDATE SKIP LOCKED
    `

    if (candidates.length === 0) return []

    const candidateIds = candidates.map((c) => c.outboxId)

    // 原子抢占：UPDATE status=PENDING/DISPATCHING-timeout → DISPATCHING
    //   注：Prisma updateMany 不支持 { increment: 1 } 原子操作；
    //   attemptCount++ 在此之后独立做
    const updated = await tx.inviteOnboardingOutbox.updateMany({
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

    // attemptCount++ 独立做（Prisma updateMany 不支持 increment）
    for (const id of candidateIds) {
      await tx.inviteOnboardingOutbox.update({
        where: { outboxId: id },
        data: { attemptCount: { increment: 1 } },
      })
    }

    // 取抢占成功的完整行（in same transaction）
    const rows = await tx.inviteOnboardingOutbox.findMany({
      where: {
        outboxId: { in: candidateIds },
        status: "DISPATCHING",
        claimedBy: workerId,
      },
      select: {
        outboxId: true,
        workspaceId: true,
        userId: true,
        campaignId: true,
        tokenId: true,
        taskId: true,
        attemptCount: true,
        traceId: true,
        deadlineAt: true,
      },
    })

    return rows
  })

  return result as ClaimedOutbox[]
}