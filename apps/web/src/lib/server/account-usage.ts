/**
 * 邀约账户用量聚合服务（A1，docs/invite-governance-closure-hardening.md P1）
 *
 * 三域归属：Hermes / Governance
 *
 * 目标：让管理员端「邀约详情 → 每账户」看到
 *   1. 按模型的 token 用量（calls / input / output / total / credits）
 *   2. 真实预算用量与降级状态（复用 budget-usage 统计口径）
 *   3. budgetGuard 拦截/降级事件（budget.exhausted / budget.check.degraded / ...）
 *
 * 归属规则（方案 §A1）：
 *   binding → (userId, workspaceId)；在该作用域内聚合 ModelUsageRecord
 *   与 AuditLog。旧用量无 campaignId/bindingId 引用键，按 (userId, workspaceId)
 *   兜底归因 —— TESTER ws 为用户独立沙箱，作用域内归因安全。
 *
 * RBAC 前置：调用方必须先通过 resolveCampaignReadScope（路由层负责）。
 */

import { prisma } from "@/lib/prisma";
import { AuditAction } from "@orrix/agent-os/event-contracts";

export interface AccountUsageByModel {
  model: string;
  provider: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  creditsUsed: number;
}

export interface AccountBudgetSnapshot {
  policyId: string | null;
  quota: { task: number; realLlmCall: number; connectorCall: number } | null;
  used: { task: number; realLlmCall: number; connectorCall: number } | null;
  remaining: { task: number; realLlmCall: number; connectorCall: number } | null;
  degraded: boolean;
}

export interface AccountAlerts {
  /** 当日预算耗尽拦截次数（budget.exhausted） */
  exhaustedToday: number;
  /** 当日降级事件次数（budget.check.degraded，如节点不在白名单） */
  degradedToday: number;
  lastEventAt: string | null;
}

export interface CampaignAccountUsage {
  bindingId: string;
  userId: string;
  workspaceId: string;
  tokenId: string | null;
  role: string;
  bindingStatus: string;
  /** 账户状态（ACTIVE/DISABLED）：前端据此区分「已暂停」与「普通撤销」 */
  userStatus: string;
  /** 邮箱指纹（不返回明文 email，PII 最小化） */
  emailFingerprint: string | null;
  boundAt: string;
  usage: {
    /** 当日（本地时区零点起）按模型 */
    todayByModel: AccountUsageByModel[];
    /** 累计按模型 */
    totalByModel: AccountUsageByModel[];
    todayTotals: { calls: number; totalTokens: number; creditsUsed: number };
    totalTotals: { calls: number; totalTokens: number; creditsUsed: number };
    /** 最近一次调用时间（null = 从未调用） */
    lastUsedAt: string | null;
  };
  budget: AccountBudgetSnapshot;
  alerts: AccountAlerts;
}

function startOfLocalDay(now = new Date()): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function normalizeByModel(
  rows: Array<{
    model: string;
    provider: string;
    _count: { _all: number };
    _sum: { inputTokens: number | null; outputTokens: number | null; totalTokens: number | null; creditsUsed: number | null };
  }>,
): AccountUsageByModel[] {
  return rows
    .map((g) => ({
      model: g.model,
      provider: g.provider,
      calls: g._count._all,
      inputTokens: g._sum.inputTokens ?? 0,
      outputTokens: g._sum.outputTokens ?? 0,
      totalTokens: g._sum.totalTokens ?? 0,
      creditsUsed: round2(g._sum.creditsUsed ?? 0),
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens);
}

/** 单账户聚合：ModelUsageRecord（今日 + 累计）+ budgetGuard 事件 */
async function aggregateAccount(input: {
  bindingId: string;
  userId: string;
  workspaceId: string;
  role: string;
  bindingStatus: string;
  userStatus: string;
  emailFingerprint: string | null;
  boundAt: Date;
  tokenId: string | null;
  dayStart: Date;
  referenceFilter: { campaignId?: string };
}): Promise<CampaignAccountUsage> {
  const { bindingId, userId, workspaceId, dayStart, referenceFilter } = input;

  // 归属过滤：优先 A4 引用键（campaignId），有值即用；否则 (userId, workspaceId) 兜底。
  // 注意：同一 TESTER ws 理论上可关联多个 campaign（userId+campaignId 唯一约束），
  // 引用键命中更精确；无引用键的历史记录在 ws 沙箱内归因安全。
  const usageWhere = {
    workspaceId,
    userId,
    ...(referenceFilter.campaignId
      ? { OR: [{ campaignId: referenceFilter.campaignId }, { campaignId: null }] }
      : {}),
  };

  const [todayByModelRows, totalByModelRows, lastRecord, exhaustedToday, degradedToday, lastBudgetEvent] =
    await Promise.all([
      prisma.modelUsageRecord.groupBy({
        by: ["model", "provider"],
        where: { ...usageWhere, createdAt: { gte: dayStart } },
        _count: { _all: true },
        _sum: { inputTokens: true, outputTokens: true, totalTokens: true, creditsUsed: true },
      }),
      prisma.modelUsageRecord.groupBy({
        by: ["model", "provider"],
        where: usageWhere,
        _count: { _all: true },
        _sum: { inputTokens: true, outputTokens: true, totalTokens: true, creditsUsed: true },
      }),
      prisma.modelUsageRecord.findFirst({
        where: usageWhere,
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      }),
      prisma.auditLog.count({
        where: {
          workspaceId,
          action: AuditAction.BUDGET_EXHAUSTED,
          createdAt: { gte: dayStart },
        },
      }),
      prisma.auditLog.count({
        where: {
          workspaceId,
          action: AuditAction.BUDGET_CHECK_DEGRADED,
          createdAt: { gte: dayStart },
        },
      }),
      prisma.auditLog.findFirst({
        where: {
          workspaceId,
          action: { in: [AuditAction.BUDGET_EXHAUSTED, AuditAction.BUDGET_CHECK_DEGRADED] },
        },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      }),
    ]);

  const todayByModel = normalizeByModel(todayByModelRows);
  const totalByModel = normalizeByModel(totalByModelRows);

  const sumTokens = (rows: AccountUsageByModel[]) =>
    rows.reduce(
      (acc, r) => ({
        calls: acc.calls + r.calls,
        totalTokens: acc.totalTokens + r.totalTokens,
        creditsUsed: round2(acc.creditsUsed + r.creditsUsed),
      }),
      { calls: 0, totalTokens: 0, creditsUsed: 0 },
    );

  return {
    bindingId,
    userId,
    workspaceId,
    tokenId: input.tokenId,
    role: input.role,
    bindingStatus: input.bindingStatus,
    userStatus: input.userStatus,
    emailFingerprint: input.emailFingerprint,
    boundAt: input.boundAt.toISOString(),
    usage: {
      todayByModel,
      totalByModel,
      todayTotals: sumTokens(todayByModel),
      totalTotals: sumTokens(totalByModel),
      lastUsedAt: lastRecord?.createdAt.toISOString() ?? null,
    },
    // budget 快照由路由层按 campaign 当前策略填充（服务内不重复解析）
    budget: { policyId: null, quota: null, used: null, remaining: null, degraded: false },
    alerts: {
      exhaustedToday,
      degradedToday,
      lastEventAt: lastBudgetEvent?.createdAt.toISOString() ?? null,
    },
  };
}

/**
 * 聚合指定 Campaign 下全部账户（binding）的用量 / 预算 / 告警。
 *
 * @param campaignId Campaign ID（调用方须已通过 resolveCampaignReadScope）
 * @param campaignWorkspaceId Campaign 所在 ws
 * @param currentPolicyId 当前生效的 BudgetPolicy（用于填充 budget 快照）
 */
export async function getCampaignAccountUsages(input: {
  campaignId: string;
  campaignWorkspaceId: string;
  currentPolicyId: string;
}): Promise<CampaignAccountUsage[]> {
  const { campaignId, campaignWorkspaceId, currentPolicyId } = input;

  const [bindings, policy] = await Promise.all([
    prisma.testerWorkspaceBinding.findMany({
      where: { campaignId },
      orderBy: { boundAt: "desc" },
      select: {
        bindingId: true,
        userId: true,
        workspaceId: true,
        tokenId: true,
        role: true,
        status: true,
        boundAt: true,
        token: { select: { emailFingerprint: true } },
      },
    }),
    prisma.budgetPolicy.findUnique({
      where: { policyId: currentPolicyId },
      select: {
        policyId: true,
        dailyTaskQuota: true,
        dailyRealLlmCallQuota: true,
        connectorCallQuota: true,
      },
    }),
  ]);

  if (bindings.length === 0) return [];

  // TesterWorkspaceBinding 无 user 关系（schema 仅 userId 标量），批量查询账户状态
  // （前端据 userStatus 区分「已暂停」REVOKED+DISABLED 与「普通撤销」仅 REVOKED）
  const users = await prisma.user.findMany({
    where: { id: { in: [...new Set(bindings.map((b) => b.userId))] } },
    select: { id: true, status: true },
  });
  const userStatusById = new Map(users.map((u) => [u.id, u.status]));

  const dayStart = startOfLocalDay();

  // budgetGuard 的当日计数口径按 ws 统计（见 budget-usage.ts / budget-guard.ts）；
  // 单账户卡片无法从 AuditLog 区分到 userId（count 无该维度），因此 budget.used
  // 展示 ws 级用量（与「预算用量」Tab 同口径，避免误导性的伪账户级数字）。
  const [taskCount, realLlmCallCount, connectorCallCount] = policy
    ? await Promise.all([
        prisma.auditLog.count({
          where: { workspaceId: campaignWorkspaceId, action: AuditAction.TASK_DISPATCH, createdAt: { gte: dayStart } },
        }),
        prisma.auditLog.count({
          where: { workspaceId: campaignWorkspaceId, action: AuditAction.MODEL_ROUTE, createdAt: { gte: dayStart } },
        }),
        prisma.auditLog.count({
          where: { workspaceId: campaignWorkspaceId, action: AuditAction.CONNECTOR_EXECUTE, createdAt: { gte: dayStart } },
        }),
      ])
    : [0, 0, 0];

  const budgetSnapshot: AccountBudgetSnapshot = policy
    ? {
        policyId: policy.policyId,
        quota: {
          task: policy.dailyTaskQuota,
          realLlmCall: policy.dailyRealLlmCallQuota,
          connectorCall: policy.connectorCallQuota,
        },
        used: { task: taskCount, realLlmCall: realLlmCallCount, connectorCall: connectorCallCount },
        remaining: {
          task: Math.max(0, policy.dailyTaskQuota - taskCount),
          realLlmCall: Math.max(0, policy.dailyRealLlmCallQuota - realLlmCallCount),
          connectorCall: Math.max(0, policy.connectorCallQuota - connectorCallCount),
        },
        degraded:
          policy.dailyTaskQuota - taskCount <= 0 ||
          policy.dailyRealLlmCallQuota - realLlmCallCount <= 0 ||
          policy.connectorCallQuota - connectorCallCount <= 0,
      }
    : { policyId: null, quota: null, used: null, remaining: null, degraded: false };

  const accounts = await Promise.all(
    bindings.map((b) =>
      aggregateAccount({
        bindingId: b.bindingId,
        userId: b.userId,
        workspaceId: b.workspaceId,
        role: b.role,
        bindingStatus: b.status,
        userStatus: userStatusById.get(b.userId) ?? "ACTIVE",
        emailFingerprint: b.token?.emailFingerprint ?? null,
        boundAt: b.boundAt,
        tokenId: b.tokenId,
        dayStart,
        referenceFilter: { campaignId },
      }),
    ),
  );

  return accounts.map((a) => ({ ...a, budget: budgetSnapshot }));
}

/** 路由层方便函数：本地零点（与 budget 统计口径一致） */
export function governanceDayStart(now = new Date()): { dayStart: Date; now: Date } {
  return { dayStart: startOfLocalDay(now), now };
}
