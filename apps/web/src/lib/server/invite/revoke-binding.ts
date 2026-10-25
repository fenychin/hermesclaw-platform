/**
 * TesterWorkspaceBinding 撤销服务
 *
 * 三域归属：Hermes / Governance
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 撤销逻辑
 * ═══════════════════════════════════════════════════════════════════════════
 *
 *   1. 条件 UPDATE: ACTIVE → REVOKED（防并发，updateMany WHERE status='ACTIVE'）
 *   2. 设置 revokedAt = now, revokedBy = revokedBy
 *   3. 写审计 tester.binding.revoke（riskLevel=medium, status=success）
 *   4. 可选：停用关联 Workspace（将 WorkspaceMember 角色降级或移除）
 *
 * 幂等：已 REVOKED 的 binding 返回 already-revoked，不重复写审计。
 * 原子性：状态更新 + 审计写入包裹在单一 prisma.$transaction 内。
 *
 * ═══════════════════════════════════════════════════════════════════════════
 */

import { prisma } from "@/lib/prisma"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { fingerprintEmail } from "@/lib/server/invite/token-hash"
import { sanitizeAuditReason } from "@/lib/server/audit-text"

export interface RevokeBindingInput {
  bindingId: string
  /** userId of admin/owner；Campaign 联动撤销时传 "system" */
  revokedBy: string
  reason?: string
  /**
   * P3-S2：调用方预检得到的 campaignId。传入时事务内二次校验 binding 归属，
   * 防预检与执行之间 binding 被改挂到其他 campaign（并发归属漂移）。
   */
  expectedCampaignId?: string
}

export type RevokeBindingResult =
  | { kind: "success"; bindingId: string }
  | { kind: "already-revoked"; bindingId: string }
  | { kind: "not-found" }

/**
 * 撤销单个 TesterWorkspaceBinding。
 *
 * - 使用条件 updateMany（WHERE status='ACTIVE'）防止并发双撤销。
 * - 返回 already-revoked 时为幂等短路，不重复写审计。
 * - 审计 contextSnapshot 包含 previousStatus / reason / revokedBy /
 *   campaignId / userId / workspaceId，满足 §3.5 四层日志链关联要求。
 *
 * @deprecated 2026-10-23：本函数仅撤销 binding、不禁用账户，而 binding 状态
 * 不在任何请求路径上校验（会话链路唯一硬闸门是 User.status=DISABLED），
 * 单独调用对已登录 tester 无阻断效果。治理入口请使用 suspendCampaignAccount
 * （完整暂停语义）。保留本函数仅供 campaign 级批量级联事务内复用，禁止作为
 * 独立治理动作新增调用方。
 */
export async function revokeTesterBinding(
  input: RevokeBindingInput,
): Promise<RevokeBindingResult> {
  const { bindingId, revokedBy, reason, expectedCampaignId } = input

  // 先取 binding 基本信息（用于审计 contextSnapshot + 判定 not-found / already-revoked）
  const binding = await prisma.testerWorkspaceBinding.findUnique({
    where: { bindingId },
    select: {
      bindingId: true,
      userId: true,
      workspaceId: true,
      campaignId: true,
      status: true,
    },
  })

  if (!binding) {
    return { kind: "not-found" }
  }

  if (binding.status === "REVOKED") {
    return { kind: "already-revoked", bindingId }
  }

  // P3-S2：归属防御性校验（预检与执行间 binding 被改挂时的兜底）
  if (expectedCampaignId && binding.campaignId !== expectedCampaignId) {
    return { kind: "not-found" }
  }

  await prisma.$transaction(async (tx) => {
    // 1. 条件 UPDATE: ACTIVE → REVOKED（防并发）
    const update = await tx.testerWorkspaceBinding.updateMany({
      where: { bindingId, status: "ACTIVE" },
      data: {
        status: "REVOKED",
        revokedAt: new Date(),
        revokedBy,
      },
    })

    if (update.count === 0) {
      // 并发场景：已被其他请求撤销，视为幂等成功短路
      // —— 不写审计，避免重复；外层返回 already-revoked
      return
    }

    // 2. 写审计 tester.binding.revoke
    // P3-S7：reason 经 sanitizeAuditReason 清洗（trim + 截断），
    // detail 只落 reason 指纹，不落明文（§4 S7「detail 一律用 fingerprint」）
    const safeReason = sanitizeAuditReason(reason)
    await tx.auditLog.create({
      data: {
        workspaceId: binding.workspaceId,
        actor: revokedBy,
        action: AuditAction.TESTER_BINDING_REVOKE,
        targetType: "TesterWorkspaceBinding",
        targetId: bindingId,
        detail: `撤销 TesterWorkspaceBinding: userId=${binding.userId}` +
          (safeReason ? `, reasonFingerprint=${fingerprintEmail(safeReason)}` : ""),
        riskLevel: "medium",
        status: "success",
        contextSnapshot: {
          previousStatus: "ACTIVE",
          reason: safeReason,
          revokedBy,
          campaignId: binding.campaignId,
          userId: binding.userId,
          workspaceId: binding.workspaceId,
        },
      },
    })
  })

  return { kind: "success", bindingId }
}
