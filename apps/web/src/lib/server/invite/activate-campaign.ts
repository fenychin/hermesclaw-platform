/**
 * activateInviteCampaign — InviteCampaign 审批通过后的激活函数
 *
 * 三域归属：Hermes / Governance
 *
 * 关键约束：
 *   1. 幂等：仅允许 PENDING_APPROVAL → ACTIVE 一次转换；重复调用返回已激活状态不报错
 *   2. 事务原子性：Campaign.status + 审计必须单事务
 *   3. 按 P0 token-delivery 决策：激活后 **不** 签发 InviteToken
 *   4. requiredSigners 已被 ApprovalCheckpoint 已批准的事实前提校验；
 *      本函数不再二次校验签名（由 decideApprovalCheckpoint 负责）
 */

import { prisma } from "@/lib/prisma"
import { AuditAction } from "@hermesclaw/event-contracts"

export type ActivateResult =
  | { kind: "activated"; campaignId: string; approvedBy: string }
  | { kind: "already-active"; campaignId: string }
  | { kind: "rejected-or-closed"; campaignId: string; status: string }
  | { kind: "not-found"; campaignId: string }

export interface ActivateInput {
  campaignId: string
  /** 审批通过决定者 userId（来自 ApprovalCheckpoint.decidedBy） */
  approvedBy: string
  /** 可选 context snapshot 用于审计 */
  approvalCheckpointId?: string
}

/**
 * 激活 InviteCampaign：PENDING_APPROVAL → ACTIVE
 * 必须幂等；并发调用安全（依赖 status 条件更新）
 */
export async function activateInviteCampaign(
  input: ActivateInput,
): Promise<ActivateResult> {
  const { campaignId, approvedBy } = input

  return await prisma.$transaction(async (tx) => {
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
          tokenDeliveryStatus: "TOKEN_DELIVERY_NOT_AVAILABLE_IN_P0",
        },
      },
    })

    return {
      kind: "activated",
      campaignId,
      approvedBy,
    } as const
  })
}