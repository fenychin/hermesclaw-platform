/**
 * 治理作用域解析服务（Governance Scope）
 *
 * 三域归属：Hermes / Governance
 *
 * 背景（2026-09-05 P0 修复，方案 docs/invite-governance-closure-hardening.md）：
 *   审批流创建的 InviteCampaign 与其默认 BudgetPolicy 位于被邀人的 TESTER
 *   workspace（ws-user-*），而治理操作由全局管理员在其自身 workspace 发起。
 *   既有“policy.workspaceId === 调用方 workspaceId”的租户隔离校验会把管理员的
 *   治理读取/配额调整全部误伤（详情页“预算用量”恒不可用、“调整配额”不生效）。
 *
 * 本模块提供统一的跨租户可达性判定：
 *   1. 对象（policy / campaign）属于调用方 workspace → 直接可达；
 *   2. 否则仅当 调用方为全局管理员 且 目标 workspace.kind === TESTER 时可达
 *      （邀约治理专域；禁止全局管理员借由此通道读取任意组织数据）。
 *
 * 普通成员/OWNER 语义保持不变（仍走 workspaceId 全等）。
 */

import { prisma } from "@/lib/prisma";

export type ScopeDecision<T> =
  | { authorized: true; value: T }
  | { authorized: false; reason: "not_found" | "forbidden" };

export interface PolicyReadScope {
  /** 用量统计应基于的目标 workspace（= policy 所在 ws） */
  countWorkspaceId: string;
  kind: "TESTER" | "STANDARD";
}

/**
 * 解析 BudgetPolicy 的可读作用域。
 *
 * 规则：
 *   1. policy 不存在 → not_found
 *   2. policy.workspaceId === callerWorkspaceId → 可达（调用方已过角色门禁）
 *   3. 否则 callerGlobalAdmin && 目标 ws kind === TESTER → 可达
 *   4. 其余 → forbidden
 */
export async function resolvePolicyUsageReadScope(input: {
  policyId: string;
  callerWorkspaceId: string;
  callerGlobalAdmin: boolean;
}): Promise<ScopeDecision<PolicyReadScope>> {
  const { policyId, callerWorkspaceId, callerGlobalAdmin } = input;

  const policy = await prisma.budgetPolicy.findUnique({
    where: { policyId },
    select: { workspaceId: true },
  });
  if (!policy) return { authorized: false, reason: "not_found" };

  if (policy.workspaceId === callerWorkspaceId) {
    return {
      authorized: true,
      value: { countWorkspaceId: policy.workspaceId, kind: "STANDARD" },
    };
  }

  if (callerGlobalAdmin) {
    const targetWs = await prisma.workspace.findUnique({
      where: { id: policy.workspaceId },
      select: { id: true, kind: true },
    });
    if (targetWs?.kind === "TESTER") {
      return {
        authorized: true,
        value: { countWorkspaceId: policy.workspaceId, kind: targetWs.kind },
      };
    }
  }

  return { authorized: false, reason: "forbidden" };
}

export interface CampaignReadScope {
  campaignId: string;
  /** Campaign 所在 workspace（聚合查询应基于该 ws） */
  workspaceId: string;
  kind: "TESTER" | "STANDARD";
}

/**
 * 解析 InviteCampaign 的治理可读作用域（A1 账户聚合服务前置校验）。
 *
 * 规则与 resolvePolicyUsageReadScope 一致：
 *   1. campaign 不存在 → not_found
 *   2. campaign.workspaceId === callerWorkspaceId → 可达
 *   3. 否则 callerGlobalAdmin && 目标 ws kind === TESTER → 可达
 *   4. 其余 → forbidden
 */
export async function resolveCampaignReadScope(input: {
  campaignId: string;
  callerWorkspaceId: string;
  callerGlobalAdmin: boolean;
}): Promise<ScopeDecision<CampaignReadScope>> {
  const { campaignId, callerWorkspaceId, callerGlobalAdmin } = input;

  const campaign = await prisma.inviteCampaign.findUnique({
    where: { campaignId },
    select: { campaignId: true, workspaceId: true },
  });
  if (!campaign) return { authorized: false, reason: "not_found" };

  if (campaign.workspaceId === callerWorkspaceId) {
    return {
      authorized: true,
      value: { campaignId: campaign.campaignId, workspaceId: campaign.workspaceId, kind: "STANDARD" },
    };
  }

  if (callerGlobalAdmin) {
    const targetWs = await prisma.workspace.findUnique({
      where: { id: campaign.workspaceId },
      select: { id: true, kind: true },
    });
    if (targetWs?.kind === "TESTER") {
      return {
        authorized: true,
        value: { campaignId: campaign.campaignId, workspaceId: campaign.workspaceId, kind: targetWs.kind },
      };
    }
  }

  return { authorized: false, reason: "forbidden" };
}

export interface CampaignBudgetTarget {
  campaignId: string;
  /** Campaign 所在 workspace（新策略应创建于该 ws） */
  workspaceId: string;
  /** 当前绑定的旧策略（重绑审计用） */
  budgetPolicyId: string;
}

/**
 * 解析 “为指定 InviteCampaign 重绑预算策略” 的目标作用域。
 *
 * 规则：
 *   1. campaign 不存在 → not_found
 *   2. campaign.workspaceId === callerWorkspaceId → 可达（workspace OWNER 可调整本 ws 邀约配额）
 *   3. 否则 callerGlobalAdmin && 目标 ws kind === TESTER → 可达（审批型邀约在 TESTER ws）
 *   4. 其余 → forbidden
 */
export async function resolveCampaignBudgetTarget(input: {
  campaignId: string;
  callerWorkspaceId: string;
  callerGlobalAdmin: boolean;
}): Promise<ScopeDecision<CampaignBudgetTarget>> {
  const { campaignId, callerWorkspaceId, callerGlobalAdmin } = input;

  const campaign = await prisma.inviteCampaign.findUnique({
    where: { campaignId },
    select: { campaignId: true, workspaceId: true, budgetPolicyId: true },
  });
  if (!campaign) return { authorized: false, reason: "not_found" };

  if (campaign.workspaceId === callerWorkspaceId) {
    return { authorized: true, value: campaign };
  }

  if (callerGlobalAdmin) {
    const targetWs = await prisma.workspace.findUnique({
      where: { id: campaign.workspaceId },
      select: { id: true, kind: true },
    });
    if (targetWs?.kind === "TESTER") {
      return { authorized: true, value: campaign };
    }
  }

  return { authorized: false, reason: "forbidden" };
}
