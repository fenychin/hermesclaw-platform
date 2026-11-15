/**
 * DISABLED 账户禁用原因判定 —— 「邀约已关闭/过期」专属登录提示（2026-11-06）
 *
 * 三域归属：Hermes / Governance
 *
 * 背景（ADMIN 反馈）：已关闭/已过期的邀约账户被治理联动禁用后，登录只看到
 * 通用「账户已被禁用，请联系管理员」，无法区分是平台故障还是邀约到期，
 * 用户误以为是平台 bug。本判定让登录闸门对「邀约治理禁用」返回专属错误码
 * ACCOUNT_EXPIRED 与文案「账户已过期，请联系管理员」（登录页同步弹窗告示）。
 *
 * 判定口径（与 prisma/backfill-disable-stale-tester-accounts.ts 一致）：
 *   A. binding 形态：存在 TesterWorkspaceBinding 且其 campaign 处于终态
 *      CLOSED / EXPIRED（revoke 补刀 / sweep 过期联动的产物）；
 *   B. waitlist 形态：无 binding，用户的 TESTER workspace 上直接挂着终态
 *      campaign（waitlist 审批创建形态，campaign.workspaceId 即用户 ws）。
 *
 * 安全约束：
 *   - 仅在有明确邀约治理痕迹（终态 campaign）时返回 true；其余 DISABLED
 *     （含未来新增的其他禁用来源）一律回退通用文案，避免把未知禁用原因
 *     误报成「已过期」；
 *   - 形态 B 必须限定 workspace.kind=TESTER —— redeem 形态的
 *     campaign.workspaceId 指向治理方 STANDARD ws，不得据其误判；
 *   - 本判定仅在登录闸门 user.status === "DISABLED" 分支内执行（低频路径），
 *     且响应与密码比对结果无关（维持 P3 N-04 防密码枚举约束）。
 */

import { prisma } from "@/lib/prisma";

/** 邀约终态：与 sweep-expiry / revoke 的治理终态一致 */
const INVITE_TERMINAL_STATUSES = ["CLOSED", "EXPIRED"] as const;

/**
 * 判定该 DISABLED 账户是否为「邀约已关闭/过期」账户。
 *
 * @returns true = 邀约治理禁用（登录返回 ACCOUNT_EXPIRED 专属提示）；
 *          false = 其他禁用来源（登录返回通用禁用文案）
 */
export async function isInviteExpiredAccount(userId: string): Promise<boolean> {
  // 形态 A：binding 形态 —— binding 存在且其 campaign 已终态
  // @@unique([userId, campaignId])：同一用户可能有多条 binding（多 campaign），
  // 任一 binding 挂终态 campaign 即视为邀约治理禁用
  const bindings = await prisma.testerWorkspaceBinding.findMany({
    where: { userId },
    select: {
      campaign: { select: { status: true } },
    },
  });
  if (
    bindings.some((b) =>
      (INVITE_TERMINAL_STATUSES as readonly string[]).includes(b.campaign.status),
    )
  ) {
    return true;
  }

  // 形态 B：waitlist 形态 —— 无 binding，用户 TESTER ws 上直挂终态 campaign
  // 必须限定 kind=TESTER（见文件头安全约束），防止治理方 STANDARD ws 上的
  // 终态 campaign 造成误判
  const testerMemberships = await prisma.workspaceMember.findMany({
    where: { userId, workspace: { kind: "TESTER" } },
    select: { workspaceId: true },
  });
  if (testerMemberships.length === 0) return false;
  const terminalCampaign = await prisma.inviteCampaign.findFirst({
    where: {
      workspaceId: { in: testerMemberships.map((m) => m.workspaceId) },
      status: { in: [...INVITE_TERMINAL_STATUSES] },
    },
    select: { campaignId: true },
  });
  return terminalCampaign !== null;
}
