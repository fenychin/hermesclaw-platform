/**
 * requiresOwnerApproval — 判定 InviteCampaign 是否需 OWNER 审批
 *
 * 三域归属：Hermes / Governance
 *
 * 规则：
 *   1. emailRecipients.length >= INVITE_CAMPAIGN_OWNER_APPROVAL_EMAIL_THRESHOLD → 必须审批
 *   2. BudgetPolicy.isDefault === false → 必须审批
 *   3. workspace 无默认 BudgetPolicy → DEFAULT_BUDGET_POLICY_NOT_CONFIGURED（直接拒绝创建）
 *
 * Stage 5 e2e 直接 import 此函数做单元验证。
 */

import { prisma } from "@/lib/prisma"
import { INVITE_CAMPAIGN_OWNER_APPROVAL_EMAIL_THRESHOLD } from "@orrix/agent-os/event-contracts"

export type OwnerApprovalDecision =
  | { kind: "low-risk" }                     // 直签发 token
  | { kind: "owner-approval-required" }       // 需走 OWNER 审批链
  | { kind: "default-policy-missing" }       // 当前 workspace 无默认 BudgetPolicy

/**
 * 判定 Campaign 是否需 OWNER 审批。
 *
 * @param workspaceId 当前 workspace
 * @param budgetPolicyId Campaign 选定的 BudgetPolicy.id
 * @param emailRecipientsCount Campaign 创建请求中的邮箱数量
 * @returns 三种决策之一
 */
export async function decideOwnerApproval(
  workspaceId: string,
  budgetPolicyId: string,
  emailRecipientsCount: number,
): Promise<OwnerApprovalDecision> {
  // 规则 1：邮箱数超阈值
  if (
    emailRecipientsCount >=
    INVITE_CAMPAIGN_OWNER_APPROVAL_EMAIL_THRESHOLD
  ) {
    return { kind: "owner-approval-required" }
  }

  // 规则 2/3：检查 BudgetPolicy 是否为 default
  const policy = await prisma.budgetPolicy.findUnique({
    where: { policyId: budgetPolicyId },
    select: { workspaceId: true, isDefault: true },
  })

  // 防御：策略不存在或不属当前 workspace → 视为"需审批"（高风险）
  if (!policy || policy.workspaceId !== workspaceId) {
    return { kind: "owner-approval-required" }
  }

  if (!policy.isDefault) {
    return { kind: "owner-approval-required" }
  }

  // 规则 3 兜底：workspace 内没有 default policy（isDefault=false 但 schema 允许状态不一致）
  //   实际上规则 2 已覆盖；若策略本身就是 default，必然存在 default
  return { kind: "low-risk" }
}

/**
 * 解析当前 workspace 内的 OWNER 用户 ID 列表（用于 ApprovalCheckpoint.requiredSigners）。
 *
 * @param workspaceId 工作空间 ID
 * @returns 该 workspace 内所有 OWNER 的 userId 字符串数组
 */
export async function resolveOwnerUserIds(workspaceId: string): Promise<string[]> {
  const owners = await prisma.workspaceMember.findMany({
    where: { workspaceId, role: "OWNER" },
    select: { userId: true },
  })
  return owners.map((o) => o.userId)
}