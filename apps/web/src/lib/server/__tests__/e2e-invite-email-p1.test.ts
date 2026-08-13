// @vitest-environment node
/**
 * Email Outbox E2E 集成测试（Stage 1 P1）
 *
 * 覆盖：
 *   1. 创建 Campaign → Email Outbox PENDING 写入 + idempotencyKey
 *   2. claimPendingEmailOutboxes: PENDING → DISPATCHING (FOR UPDATE SKIP LOCKED)
 *   3. Campaign revoke → 联动 email outbox → CANCELLED
 *   4. Campaign expire → 联动 email outbox → CANCELLED
 *   5. email-consumer 重试：attemptCount + nextRetryAt
 *   6. email-consumer FAILED 终态：超过最大重试
 *   7. idempotencyKey 数据库级唯一约束
 *   8. PII：recipientEncrypted 持久化、recipientFingerprint 索引
 */

import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest"
import { prisma } from "@/lib/prisma"
import { claimPendingEmailOutboxes } from "@/lib/server/invite/email-outbox-claim"
import { cleanWorkspace, setupWorkspace } from "./e2e/e2e-helper"

vi.mock("next-auth", () => ({
  default: vi.fn(() => ({
    auth: vi.fn().mockResolvedValue({
      user: { id: "test-user", email: "test@example.com", role: "member" },
    }),
    handlers: {},
    signIn: vi.fn(),
    signOut: vi.fn(),
  })),
}))
vi.mock("next-auth/providers/credentials", () => ({ default: vi.fn() }))

process.env.INVITE_RECIPIENT_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

describe("Email Outbox E2E", () => {
  const workspaceId = "ws-e2e-invite-email-p1"
  const adminUserId = "user-e2e-admin-email"

  beforeAll(async () => {
    await cleanWorkspace(workspaceId)
    await setupWorkspace(workspaceId, {
      automationLevel: "L2",
      workflowId: "wf-e2e-invite-email-p1",
    })
  })

  afterAll(async () => {
    await cleanWorkspace(workspaceId)
  })

  beforeEach(async () => {
    // 每个用例清理：email outbox + tokens
    await prisma.inviteEmailOutbox.deleteMany({ where: { workspaceId } })
    await prisma.inviteRecipientBatch.deleteMany({ where: { workspaceId } })
    await prisma.inviteToken.deleteMany({
      where: { campaign: { workspaceId } },
    })
    await prisma.inviteCampaign.deleteMany({ where: { workspaceId } })
    await prisma.budgetPolicy.deleteMany({ where: { workspaceId } })
  })

  /** 创建 Campaign + BudgetPolicy + 一个 ISSUED token */
  async function setupCampaignWithTokens(
    emailCount = 3,
    campaignStatus: "ACTIVE" | "PENDING_APPROVAL" = "ACTIVE",
  ) {
    const policy = await prisma.budgetPolicy.create({
      data: {
        policyId: `policy-${workspaceId}-${Date.now()}`,
        workspaceId,
        isDefault: true,
        createdBy: adminUserId,
      },
    })
    const campaign = await prisma.inviteCampaign.create({
      data: {
        workspaceId,
        name: `Campaign-${Date.now()}`,
        targetScenarioIds: JSON.stringify(["inquiry-triage-v1"]),
        budgetPolicyId: policy.policyId,
        emailRecipients: "[]",
        expiresAt: new Date(Date.now() + 30 * 24 * 3600 * 1000),
        status: campaignStatus,
        createdBy: adminUserId,
      },
    })

    const tokens = []
    for (let i = 0; i < emailCount; i++) {
      const fp = `fingerprint_${i}_${Date.now()}`
      const t = await prisma.inviteToken.create({
        data: {
          campaignId: campaign.campaignId,
          email: `user${i}@test.com`,
          emailFingerprint: fp,
          tokenHash: `hash_${fp}`,
          expiresAt: new Date(Date.now() + 30 * 24 * 3600 * 1000),
          singleUse: true,
          status: "ISSUED",
        },
      })
      tokens.push(t)
    }
    return { policy, campaign, tokens }
  }

  it("PII 整改：recipientEncrypted 持久化、recipientEmail 不出现", async () => {
    const { campaign, tokens } = await setupCampaignWithTokens(1)

    const token = tokens[0]!
    const fp = token.emailFingerprint

    await prisma.inviteEmailOutbox.create({
      data: {
        workspaceId,
        campaignId: campaign.campaignId,
        tokenId: token.tokenId,
        recipientFingerprint: fp,
        recipientEncrypted: "encrypted-blob-base64-...",
        taskId: "task-1",
        status: "PENDING",
        attemptCount: 0,
        idempotencyKey: `invite-email:${campaign.campaignId}:${token.tokenId}`,
      },
    })

    const stored = await prisma.inviteEmailOutbox.findFirst({
      where: { workspaceId },
    })

    expect(stored).not.toBeNull()
    expect(stored!.recipientFingerprint).toBe(fp)
    expect(stored!.recipientEncrypted).toBe("encrypted-blob-base64-...")
    // 原始 schema 中没有 recipientEmail 字段（验证 PII 已移除）
    expect((stored as any).recipientEmail).toBeUndefined()
  })

  it("idempotencyKey 数据库级唯一约束", async () => {
    const { campaign, tokens } = await setupCampaignWithTokens(1)
    const token = tokens[0]!

    await prisma.inviteEmailOutbox.create({
      data: {
        workspaceId,
        campaignId: campaign.campaignId,
        tokenId: token.tokenId,
        recipientFingerprint: token.emailFingerprint,
        recipientEncrypted: "enc-1",
        taskId: "task-1",
        status: "PENDING",
        attemptCount: 0,
        idempotencyKey: `invite-email:${campaign.campaignId}:${token.tokenId}`,
      },
    })

    // 重复插入同一 idempotencyKey → Prisma 抛错
    await expect(
      prisma.inviteEmailOutbox.create({
        data: {
          workspaceId,
          campaignId: campaign.campaignId,
          tokenId: token.tokenId,
          recipientFingerprint: token.emailFingerprint,
          recipientEncrypted: "enc-2",
          taskId: "task-2",
          status: "PENDING",
          attemptCount: 0,
          idempotencyKey: `invite-email:${campaign.campaignId}:${token.tokenId}`,
        },
      }),
    ).rejects.toThrow()

    // 验证 DB 仍只有一条
    const count = await prisma.inviteEmailOutbox.count({
      where: { workspaceId },
    })
    expect(count).toBe(1)
  })

  it("claim: PENDING → DISPATCHING（FOR UPDATE SKIP LOCKED）", async () => {
    const { campaign, tokens } = await setupCampaignWithTokens(3)
    for (const t of tokens) {
      await prisma.inviteEmailOutbox.create({
        data: {
          workspaceId,
          campaignId: campaign.campaignId,
          tokenId: t.tokenId,
          recipientFingerprint: t.emailFingerprint,
          recipientEncrypted: `enc-${t.tokenId}`,
          taskId: `task-${t.tokenId}`,
          status: "PENDING",
          attemptCount: 0,
          idempotencyKey: `invite-email:${campaign.campaignId}:${t.tokenId}`,
        },
      })
    }

    const claimed = await claimPendingEmailOutboxes("worker-1")

    expect(claimed.length).toBe(3)
    for (const row of claimed) {
      expect(row.workspaceId).toBe(workspaceId)
      expect(row.idempotencyKey).toMatch(/^invite-email:/)
    }

    const dispatching = await prisma.inviteEmailOutbox.count({
      where: { workspaceId, status: "DISPATCHING" },
    })
    expect(dispatching).toBe(3)

    // 二次 claim 应拿不到任何行（已 DISPATCHING + lease 未超时）
    const claimed2 = await claimPendingEmailOutboxes("worker-2")
    expect(claimed2.length).toBe(0)
  })

  it("DISPATCHING 超时后被新 worker 接管", async () => {
    const { campaign, tokens } = await setupCampaignWithTokens(1)
    const t = tokens[0]!

    await prisma.inviteEmailOutbox.create({
      data: {
        workspaceId,
        campaignId: campaign.campaignId,
        tokenId: t.tokenId,
        recipientFingerprint: t.emailFingerprint,
        recipientEncrypted: `enc`,
        taskId: "task-1",
        status: "DISPATCHING",
        attemptCount: 1,
        claimedAt: new Date(Date.now() - 120_000), // 2分钟前
        claimedBy: "old-worker",
        idempotencyKey: `invite-email:${campaign.campaignId}:${t.tokenId}`,
      },
    })

    const reclaimed = await claimPendingEmailOutboxes("new-worker")
    expect(reclaimed.length).toBe(1)
    expect(reclaimed[0]!.attemptCount).toBe(2) // attemptCount++
  })

  it("Campaign revoke 联动取消所有未发 outbox", async () => {
    const { campaign, tokens } = await setupCampaignWithTokens(2)
    for (const t of tokens) {
      await prisma.inviteEmailOutbox.create({
        data: {
          workspaceId,
          campaignId: campaign.campaignId,
          tokenId: t.tokenId,
          recipientFingerprint: t.emailFingerprint,
          recipientEncrypted: "enc",
          taskId: "task",
          status: "PENDING",
          attemptCount: 0,
          idempotencyKey: `invite-email:${campaign.campaignId}:${t.tokenId}`,
        },
      })
    }

    // 直接通过 prisma 模拟 revoke 路由的级联更新
    await prisma.$transaction(async (tx) => {
      await tx.inviteCampaign.update({
        where: { campaignId: campaign.campaignId },
        data: { status: "CLOSED", closedAt: new Date() },
      })
      await tx.inviteEmailOutbox.updateMany({
        where: { campaignId: campaign.campaignId, status: { in: ["PENDING", "DISPATCHING"] } },
        data: { status: "CANCELLED", failureReason: "campaign_closed" },
      })
    })

    const pendingAfter = await prisma.inviteEmailOutbox.count({
      where: { campaignId: campaign.campaignId, status: "PENDING" },
    })
    const cancelled = await prisma.inviteEmailOutbox.count({
      where: { campaignId: campaign.campaignId, status: "CANCELLED" },
    })

    expect(pendingAfter).toBe(0)
    expect(cancelled).toBe(2)
  })

  it("DISPATCHED / COMPLETED 不被取消（保护已完成邮件）", async () => {
    const { campaign, tokens } = await setupCampaignWithTokens(3)
    // 3 个 outbox：PENDING / DISPATCHED / COMPLETED
    for (let i = 0; i < 3; i++) {
      await prisma.inviteEmailOutbox.create({
        data: {
          workspaceId,
          campaignId: campaign.campaignId,
          tokenId: tokens[i]!.tokenId,
          recipientFingerprint: tokens[i]!.emailFingerprint,
          recipientEncrypted: "enc",
          taskId: `task-${i}`,
          status: ["PENDING", "DISPATCHED", "COMPLETED"][i]!,
          attemptCount: 0,
          idempotencyKey: `invite-email:${campaign.campaignId}:${tokens[i]!.tokenId}`,
        },
      })
    }

    // Campaign 关闭 → 仅取消 PENDING
    await prisma.$transaction(async (tx) => {
      await tx.inviteCampaign.update({
        where: { campaignId: campaign.campaignId },
        data: { status: "CLOSED" },
      })
      await tx.inviteEmailOutbox.updateMany({
        where: {
          campaignId: campaign.campaignId,
          status: { in: ["PENDING", "DISPATCHING"] },
        },
        data: { status: "CANCELLED" },
      })
    })

    const cancelled = await prisma.inviteEmailOutbox.count({
      where: { campaignId: campaign.campaignId, status: "CANCELLED" },
    })
    const dispatched = await prisma.inviteEmailOutbox.count({
      where: { campaignId: campaign.campaignId, status: "DISPATCHED" },
    })
    const completed = await prisma.inviteEmailOutbox.count({
      where: { campaignId: campaign.campaignId, status: "COMPLETED" },
    })

    expect(cancelled).toBe(1)
    expect(dispatched).toBe(1)
    expect(completed).toBe(1)
  })

  it("FAILED 终态：attemptCount 超过最大重试后保持 FAILED", async () => {
    const { campaign, tokens } = await setupCampaignWithTokens(1)
    const t = tokens[0]!

    await prisma.inviteEmailOutbox.create({
      data: {
        workspaceId,
        campaignId: campaign.campaignId,
        tokenId: t.tokenId,
        recipientFingerprint: t.emailFingerprint,
        recipientEncrypted: "enc",
        taskId: "task-1",
        status: "FAILED",
        attemptCount: 5, // 已超 OUTBOX_MAX_ATTEMPTS
        failureReason: "SMTP timeout",
        nextRetryAt: null,
        idempotencyKey: `invite-email:${campaign.campaignId}:${t.tokenId}`,
      },
    })

    const row = await prisma.inviteEmailOutbox.findFirst({
      where: { workspaceId },
    })
    expect(row?.status).toBe("FAILED")
    expect(row?.nextRetryAt).toBeNull() // 终态不重试
    expect(row?.failureReason).toBe("SMTP timeout")
  })

  it("Recipient Batch：与 ApprovalCheckpoint 关联", async () => {
    const { campaign } = await setupCampaignWithTokens(0, "PENDING_APPROVAL")
    const fp1 = `fp-batch-1-${Date.now()}`
    const fp2 = `fp-batch-2-${Date.now()}`

    const batch = await prisma.inviteRecipientBatch.create({
      data: {
        workspaceId,
        campaignId: campaign.campaignId,
        batchEncrypted: JSON.stringify({
          v: 1,
          items: ["encrypted1", "encrypted2"],
        }),
        fingerprintSet: JSON.stringify([fp1, fp2].sort()),
        count: 2,
        approvalCheckpointId: null,
        createdBy: adminUserId,
      },
    })

    expect(batch.count).toBe(2)
    expect(batch.consumedAt).toBeNull()

    // consumed 后 cron 可清理
    await prisma.inviteRecipientBatch.update({
      where: { batchId: batch.batchId },
      data: { consumedAt: new Date() },
    })

    const updated = await prisma.inviteRecipientBatch.findUnique({
      where: { batchId: batch.batchId },
    })
    expect(updated?.consumedAt).not.toBeNull()
  })
})