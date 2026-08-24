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

/**
 * 查询指定 BudgetPolicy 的配额与当日用量。
 *
 * @param policyId - BudgetPolicy.policyId
 * @param workspaceId - 调用方 workspaceId（用于租户隔离校验）
 * @returns BudgetUsageResult；策略不存在或不属于该 workspace 时返回 null
 */
export async function getBudgetUsage(
  policyId: string,
  workspaceId: string,
): Promise<BudgetUsageResult | null> {
  const policy = await prisma.budgetPolicy.findUnique({
    where: { policyId },
  });

  if (!policy || policy.workspaceId !== workspaceId) {
    return null;
  }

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
