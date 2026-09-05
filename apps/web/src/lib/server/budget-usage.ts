/**
 * BudgetPolicy 用量查询服务
 *
 * 三域归属：Hermes / Governance
 *
 * 复用 budget-guard.ts 的 AuditLog 统计口径，对外提供
 * BudgetPolicy 配额 + 当日已用量 + 剩余量 + 降级状态的只读查询。
 *
 * 统计口径（与 budget-guard.ts fetchDailyUsage 一致）：
 *   - taskCount: action = "task.dispatch"
 *   - realLlmCallCount: action = "model.route"
 *   - connectorCallCount: action = "connector.execute"
 */

import { prisma } from "@/lib/prisma";
import { AuditAction } from "@orrix/agent-os/event-contracts";
import { resolvePolicyUsageReadScope } from "@/lib/server/governance-scope";

export interface BudgetUsageResult {
  policy: {
    policyId: string;
    workspaceId: string;
    dailyTaskQuota: number;
    dailyRealLlmCallQuota: number;
    connectorCallQuota: number;
    llmNodeWhitelist: string[];
    isDefault: boolean;
  };
  usage: {
    taskCount: number;
    realLlmCallCount: number;
    connectorCallCount: number;
  };
  remaining: {
    task: number;
    realLlmCall: number;
    connectorCall: number;
  };
  degraded: boolean;
}

export interface BudgetUsageQueryOptions {
  /**
   * 治理模式（P0 修复 2026-09-05）：调用方为全局管理员时允许读取
   * 跨租户 TESTER workspace 下的邀约策略用量（见 governance-scope.ts）。
   */
  governance?: boolean;
}

/**
 * 查询指定 BudgetPolicy 的配额与当日用量。
 *
 * @param policyId - BudgetPolicy.policyId
 * @param viewerWorkspaceId - 调用方 workspaceId
 * @param options.governance - 是否启用治理跨租户只读（调用方为全局管理员时传 true）
 * @returns BudgetUsageResult；策略不存在或调用方无权限时返回 null
 */
export async function getBudgetUsage(
  policyId: string,
  viewerWorkspaceId: string,
  options: BudgetUsageQueryOptions = {},
): Promise<BudgetUsageResult | null> {
  const scope = await resolvePolicyUsageReadScope({
    policyId,
    callerWorkspaceId: viewerWorkspaceId,
    callerGlobalAdmin: options.governance === true,
  });
  if (!scope.authorized) return null;
  // 用量统计基于策略实际所在 workspace（同一 ws 内多邀约共享计数是既有口径，
  // 治理跨租户场景下目标 ws 即被邀人自己的 ws）
  const workspaceId = scope.value.countWorkspaceId;

  const policy = await prisma.budgetPolicy.findUnique({
    where: { policyId },
  });

  if (!policy) return null;

  let llmNodeWhitelist: string[] = [];
  try {
    const parsed: unknown = JSON.parse(policy.llmNodeWhitelist || "[]");
    if (Array.isArray(parsed)) {
      llmNodeWhitelist = parsed.filter(
        (s): s is string => typeof s === "string",
      );
    }
  } catch {
    // 解析失败回退空数组
  }

  const now = new Date();
  const startOfDay = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  );

  const [taskCount, realLlmCallCount, connectorCallCount] = await Promise.all([
    prisma.auditLog.count({
      where: {
        workspaceId,
        action: AuditAction.TASK_DISPATCH,
        createdAt: { gte: startOfDay },
      },
    }),
    prisma.auditLog.count({
      where: {
        workspaceId,
        action: AuditAction.MODEL_ROUTE,
        createdAt: { gte: startOfDay },
      },
    }),
    prisma.auditLog.count({
      where: {
        workspaceId,
        action: AuditAction.CONNECTOR_EXECUTE,
        createdAt: { gte: startOfDay },
      },
    }),
  ]);

  const taskRemaining = Math.max(0, policy.dailyTaskQuota - taskCount);
  const llmRemaining = Math.max(
    0,
    policy.dailyRealLlmCallQuota - realLlmCallCount,
  );
  const connectorRemaining = Math.max(
    0,
    policy.connectorCallQuota - connectorCallCount,
  );

  const degraded =
    taskRemaining === 0 ||
    llmRemaining === 0 ||
    connectorRemaining === 0;

  return {
    policy: {
      policyId: policy.policyId,
      workspaceId: policy.workspaceId,
      dailyTaskQuota: policy.dailyTaskQuota,
      dailyRealLlmCallQuota: policy.dailyRealLlmCallQuota,
      connectorCallQuota: policy.connectorCallQuota,
      llmNodeWhitelist,
      isDefault: policy.isDefault,
    },
    usage: { taskCount, realLlmCallCount, connectorCallCount },
    remaining: {
      task: taskRemaining,
      realLlmCall: llmRemaining,
      connectorCall: connectorRemaining,
    },
    degraded,
  };
}
