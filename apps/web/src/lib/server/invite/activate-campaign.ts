/**
 * activateInviteCampaign — InviteCampaign 审批通过后的激活函数
 *
 * 三域归属：Hermes / Governance
 *
 * 关键约束：
 *   1. 幂等：仅允许 PENDING_APPROVAL → ACTIVE 一次转换；重复调用返回已激活状态不报错
 *   2. 事务原子性：Campaign.status + Token 签发 + Email Outbox + 审计必须单事务
 *   3. P1 更新：审批通过后签发 Token 并创建 InviteEmailOutbox（替代 P0 的
 *      TOKEN_DELIVERY_NOT_AVAILABLE_IN_P0）
 *   4. requiredSigners 已被 ApprovalCheckpoint 已批准的事实前提校验；
 *      本函数不再二次校验签名（由 decideApprovalCheckpoint 负责）
 *
 * P1 新增字段：
 *   - issueTokens：是否签发 token（P1 默认 true）
 *   - baseUrl：用于构建 redeemUrl
 *   - templateId：可选的邮件模板 ID
 */

import crypto from "node:crypto"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { AuditAction, normalizeEmail } from "@orrix/agent-os/event-contracts"
import {
  generateRawToken,
  hashToken,
  fingerprintEmail,
} from "@/lib/server/invite/token-hash"
import {
  encryptRecipient,
  decryptRecipientBatch,
} from "@/lib/server/invite/recipient-crypto"

export type ActivateResult =
  | { kind: "activated"; campaignId: string; approvedBy: string; tokensIssued?: number; emailOutboxesCreated?: number }
  | { kind: "already-active"; campaignId: string }
  | { kind: "rejected-or-closed"; campaignId: string; status: string }
  | { kind: "not-found"; campaignId: string }

export interface ActivateInput {
  campaignId: string
  /** 审批通过决定者 userId（来自 ApprovalCheckpoint.decidedBy） */
  approvedBy: string
  /** 可选 context snapshot 用于审计 */
  approvalCheckpointId?: string
  /** P1：是否在激活时签发 token（默认 true，P0 行为为 false） */
  issueTokens?: boolean
  /** P1：用于构建 redeemUrl 的基础 URL */
  baseUrl?: string
  /** P1：可选的邮件模板 ID */
  templateId?: string
}

/**
 * 激活 InviteCampaign：PENDING_APPROVAL → ACTIVE
 * 必须幂等；并发调用安全（依赖 status 条件更新）
 */
export async function activateInviteCampaign(
  input: ActivateInput,
): Promise<ActivateResult> {
  const { campaignId, approvedBy } = input

  const result = await prisma.$transaction(async (tx) => {
    // 1. 取出当前 Campaign
    const campaign = await tx.inviteCampaign.findUnique({
      where: { campaignId },
      select: {
        campaignId: true,
        workspaceId: true,
        status: true,
      },
    })
    if (!campaign) {
      return { kind: "not-found", campaignId } as const
    }

    // 2. 已 ACTIVE → 幂等返回
    if (campaign.status === "ACTIVE") {
      return { kind: "already-active", campaignId } as const
    }

    // 3. REJECTED / EXPIRED / CLOSED → 不可激活
    if (
      campaign.status === "REJECTED" ||
      campaign.status === "EXPIRED" ||
      campaign.status === "CLOSED"
    ) {
      return {
        kind: "rejected-or-closed",
        campaignId,
        status: campaign.status,
      } as const
    }

    // 4. DRAFT / PENDING_APPROVAL → 允许激活
    if (
      campaign.status !== "DRAFT" &&
      campaign.status !== "PENDING_APPROVAL"
    ) {
      // 防御性兜底
      return {
        kind: "rejected-or-closed",
        campaignId,
        status: campaign.status,
      } as const
    }

    // 5. 条件 UPDATE：仅当 status=PENDING_APPROVAL 或 DRAFT 时才更新
    //   防止与并发 revoke / expire 操作竞争
    const updateResult = await tx.inviteCampaign.updateMany({
      where: {
        campaignId,
        status: { in: ["DRAFT", "PENDING_APPROVAL"] },
      },
      data: {
        status: "ACTIVE",
        approvedAt: new Date(),
        approvedBy,
      },
    })

    if (updateResult.count === 0) {
      // 并发失败：状态被其他流程抢改
      const latest = await tx.inviteCampaign.findUnique({
        where: { campaignId },
        select: { status: true },
      })
      return {
        kind: "rejected-or-closed",
        campaignId,
        status: latest?.status ?? "UNKNOWN",
      } as const
    }

    // 6. 写审计
    await tx.auditLog.create({
      data: {
        workspaceId: campaign.workspaceId,
        actor: approvedBy,
        action: AuditAction.INVITE_CAMPAIGN_ACTIVATE,
        targetType: "InviteCampaign",
        targetId: campaignId,
        detail: `InviteCampaign 审批通过已激活${input.approvalCheckpointId ? ` (approvalCheckpointId=${input.approvalCheckpointId})` : ""}`,
        riskLevel: "medium",
        status: "success",
        contextSnapshot: {
          approvalCheckpointId: input.approvalCheckpointId,
          issueTokens: input.issueTokens ?? true,
        },
      },
    })

    // 7. P1：审批通过后签发 Token 并创建 InviteEmailOutbox
    let tokensIssued = 0
    let emailOutboxesCreated = 0

    if (input.issueTokens !== false) {
      if (input.approvalCheckpointId) {
        const checkpoint = await tx.approvalCheckpoint.findUnique({
          where: { checkpointId: input.approvalCheckpointId },
          select: { inputSnapshot: true },
        })

        // 读取范围放宽为最小接口（含审批快照可能携带的 campaign 元数据），
        // 读取方各自带 ?? 兜底，兼容旧数据缺失字段
        const snapshot = checkpoint?.inputSnapshot as { recipientBatchId?: string; emailRecipientsFingerprints?: string[]; campaignName?: string; targetScenarioIds?: string[] } | null | undefined

        // PII 整改：从 InviteRecipientBatch 解密恢复原始 email 列表
        // 不再从 ApprovalCheckpoint.inputSnapshot.emailRecipients 读取
        const batchId: string | undefined =
          snapshot?.recipientBatchId
        const fingerprintList: string[] =
          snapshot?.emailRecipientsFingerprints ?? []

        let emailList: string[] = []
        if (batchId) {
          const batch = await tx.inviteRecipientBatch.findUnique({
            where: { batchId },
            select: { batchEncrypted: true, consumedAt: true },
          })
          if (!batch) {
            throw new Error(
              `RecipientBatch ${batchId} 不存在；无法恢复 email 列表`,
            )
          }
          emailList = decryptRecipientBatch(batch.batchEncrypted)

          // 幂等：若 batch 已 consumed（恢复已执行），跳过 token 签发
          if (batch.consumedAt) {
            // 仅审计，不重复签发
            await tx.auditLog.create({
              data: {
                workspaceId: campaign.workspaceId,
                actor: approvedBy,
                action: AuditAction.INVITE_CAMPAIGN_ACTIVATE,
                targetType: "InviteRecipientBatch",
                targetId: batchId,
                detail: `RecipientBatch 已 consumed，跳过 token 签发（幂等保护）`,
                riskLevel: "low",
                status: "success",
                contextSnapshot: {
                  campaignId,
                  batchId,
                  idempotent: true,
                },
              },
            })
            return {
              kind: "activated",
              campaignId,
              approvedBy,
              tokensIssued: 0,
              emailOutboxesCreated: 0,
            } as const
          }
        } else if (fingerprintList.length > 0) {
          // 降级路径：仅 fingerprint 但无 batch → 无法恢复原始 email，
          //   仅补建缺失的 email outbox（依赖 token.email 已存在）
          //   此分支仅在旧 P1 数据兼容时使用；新 Campaign 全部走 batch 路径
          emailList = []
        }

        const campaignName: string =
          snapshot?.campaignName ?? "InviteCampaign"
        const targetScenarioIds: string[] =
          snapshot?.targetScenarioIds ?? []

        const baseUrl =
          input.baseUrl ??
          process.env.NEXT_PUBLIC_BASE_URL ??
          "http://localhost:3000"

        for (const email of emailList) {
          if (!email || typeof email !== "string") continue
          const normalizedEmail = normalizeEmail(email)
          const fp = fingerprintEmail(normalizedEmail)

          // 幂等：检查是否已有 token（防止审批恢复重复执行）
          const existingToken = await tx.inviteToken.findFirst({
            where: {
              campaignId,
              emailFingerprint: fp,
              status: "ISSUED",
            },
            select: { tokenId: true },
          })

          if (existingToken) {
            // 已有 token → 跳过签发，但仍创建 email outbox（如缺失）
            const existingOutbox = await tx.inviteEmailOutbox.findFirst({
              where: {
                campaignId,
                recipientFingerprint: fp,
              },
              select: { outboxId: true },
            })
            if (!existingOutbox) {
              const outboxId = `email-${crypto.randomUUID()}`
              const emailTaskId = `task-email-${crypto.randomUUID()}`
              await tx.inviteEmailOutbox.create({
                data: {
                  outboxId,
                  workspaceId: campaign.workspaceId,
                  campaignId,
                  tokenId: existingToken.tokenId,
                  recipientFingerprint: fp,
                  recipientEncrypted: encryptRecipient(normalizedEmail),
                  taskId: emailTaskId,
                  status: "PENDING",
                  attemptCount: 0,
                  idempotencyKey: `invite-email:${campaignId}:${existingToken.tokenId}`,
                },
              })
              emailOutboxesCreated++
            }
            continue
          }

          // 签发 token
          const rawToken = generateRawToken()
          const tokenHashVal = hashToken(rawToken)
          const tokenRow = await tx.inviteToken.create({
            data: {
              campaignId,
              email: normalizedEmail,
              emailFingerprint: fp,
              tokenHash: tokenHashVal,
              expiresAt: new Date(
                Date.now() + 30 * 24 * 60 * 60 * 1000,
              ), // 30天
              singleUse: true,
              status: "ISSUED",
            },
          })
          tokensIssued++

          await tx.auditLog.create({
            data: {
              workspaceId: campaign.workspaceId,
              actor: approvedBy,
              action: AuditAction.INVITE_TOKEN_ISSUE,
              targetType: "InviteToken",
              targetId: tokenRow.tokenId,
              detail: `签发 InviteToken (审批后): campaignId=${campaignId}`,
              riskLevel: "low",
              status: "success",
              contextSnapshot: {
                campaignId,
                emailFingerprint: fp,
              },
            },
          })

          // 创建 email outbox（PII 整改：recipientEncrypted）
          const outboxId = `email-${crypto.randomUUID()}`
          const emailTaskId = `task-email-${crypto.randomUUID()}`
          await tx.inviteEmailOutbox.create({
            data: {
              outboxId,
              workspaceId: campaign.workspaceId,
              campaignId,
              tokenId: tokenRow.tokenId,
              recipientFingerprint: fp,
              recipientEncrypted: encryptRecipient(normalizedEmail),
              taskId: emailTaskId,
              status: "PENDING",
              attemptCount: 0,
              idempotencyKey: `invite-email:${campaignId}:${tokenRow.tokenId}`,
            },
          })
          emailOutboxesCreated++
        }

        // PII 整改：标记 batch 已消费，cron 可清理
        if (batchId && (emailOutboxesCreated > 0 || tokensIssued > 0)) {
          await tx.inviteRecipientBatch.update({
            where: { batchId },
            data: { consumedAt: new Date() },
          })
        }

        if (emailOutboxesCreated > 0 || tokensIssued > 0) {
          await tx.auditLog.create({
            data: {
              workspaceId: campaign.workspaceId,
              actor: approvedBy,
              action: AuditAction.INVITE_EMAIL_OUTBOX_CREATED,
              targetType: "InviteCampaign",
              targetId: campaignId,
              detail: `创建 InviteEmailOutbox (审批后): campaignId=${campaignId}, count=${emailOutboxesCreated}, tokensIssued=${tokensIssued}`,
              riskLevel: "medium",
              status: "success",
              contextSnapshot: {
                campaignId,
                emailOutboxCount: emailOutboxesCreated,
                tokensIssued,
              },
            },
          })
        }
      }
    }

    return {
      kind: "activated",
      campaignId,
      approvedBy,
      tokensIssued,
      emailOutboxesCreated,
    } as const
  })

  // P1 止血：事务提交后 best-effort 触发邮件投递
  // 原实现仅创建 PENDING outbox 即返回，依赖 cron 兜底；
  // 但 vercel.json 此前未注册 cron（本次已修复），仍在此处主动触发一次以缩短时延。
  // 失败不阻断激活主流程（已写审计 + 已签发 token），等待 cron 兜底重试。
  if (
    result.kind === "activated" &&
    result.emailOutboxesCreated &&
    result.emailOutboxesCreated > 0
  ) {
    try {
      const { emailConsumerTick } = await import(
        "@/lib/server/invite/email-consumer"
      )
      const baseUrl =
        input.baseUrl ??
        process.env.NEXT_PUBLIC_BASE_URL ??
        "http://localhost:3000"
      const tickResult = await emailConsumerTick(
        `activate-${campaignId}-${Date.now()}`,
        baseUrl,
        input.templateId,
      )
      logger.info(
        `[activateInviteCampaign] best-effort emailConsumerTick 完成: claimed=${tickResult.claimed}, completed=${tickResult.completed}, failed=${tickResult.failed}`,
        { campaignId },
      )
    } catch (err) {
      logger.error(
        "[activateInviteCampaign] best-effort emailConsumerTick 失败，等待 cron 兜底",
        {
          campaignId,
          error: err instanceof Error ? err.message : String(err),
        },
      )
    }
  }

  return result
}