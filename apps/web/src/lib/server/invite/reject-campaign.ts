/**
 * rejectInviteCampaign — InviteCampaign 审批拒绝时落库
 *
 * 三域归属：Hermes / Governance
 *
 * 状态机：
 *   PENDING_APPROVAL -> REJECTED（条件更新）
 *
 * 仅在审批拒绝时调用；保持幂等（已 REJECTED 则 noop）
 */

import { prisma } from "@/lib/prisma"
import { AuditAction } from "@orrix/agent-os/event-contracts"

export type RejectResult =
  | { kind: "rejected"; campaignId: string; rejectedBy: string; reason?: string }
  | { kind: "already-decided"; campaignId: string; currentStatus: string }
  | { kind: "not-found"; campaignId: string }

export interface RejectInput {
  campaignId: string
  rejectedBy: string
  reason?: string
  approvalCheckpointId?: string
}

export async function rejectInviteCampaign(
  input: RejectInput,
): Promise<RejectResult> {
  const { campaignId, rejectedBy, reason } = input

  return await prisma.$transaction(async (tx) => {
    const campaign = await tx.inviteCampaign.findUnique({
      where: { campaignId },
      select: { campaignId: true, workspaceId: true, status: true },
    })
    if (!campaign) return { kind: "not-found", campaignId }

    // 已 REJECTED → 幂等
    if (campaign.status === "REJECTED") {
      return { kind: "already-decided", campaignId, currentStatus: "REJECTED" }
    }
    // ACTIVE/CLOSED/EXPIRED → 不可拒绝
    if (
      campaign.status === "ACTIVE" ||
      campaign.status === "CLOSED" ||
      campaign.status === "EXPIRED"
    ) {
      return {
        kind: "already-decided",
        campaignId,
        currentStatus: campaign.status,
      }
    }

    // 条件更新：仅 PENDING_APPROVAL 状态允许转为 REJECTED
    const updateResult = await tx.inviteCampaign.updateMany({
      where: {
        campaignId,
        status: "PENDING_APPROVAL",
      },
      data: {
        status: "REJECTED",
        closedAt: new Date(),
        closedReason: reason
          ? `rejected: ${reason}`
          : "rejected by approval chain",
      },
    })

    if (updateResult.count === 0) {
      const latest = await tx.inviteCampaign.findUnique({
        where: { campaignId },
        select: { status: true },
      })
      return {
        kind: "already-decided",
        campaignId,
        currentStatus: latest?.status ?? "UNKNOWN",
      }
    }

    await tx.auditLog.create({
      data: {
        workspaceId: campaign.workspaceId,
        actor: rejectedBy,
        action: AuditAction.INVITE_CAMPAIGN_CLOSE,
        targetType: "InviteCampaign",
        targetId: campaignId,
        detail: `InviteCampaign 审批拒绝${reason ? `: ${reason}` : ""}`,
        riskLevel: "medium",
        status: "success",
        contextSnapshot: {
          decision: "rejected",
          approvalCheckpointId: input.approvalCheckpointId,
          reason,
        },
      },
    })

    return { kind: "rejected", campaignId, rejectedBy, reason }
  })
}