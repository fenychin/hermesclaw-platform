/**
 * @hermesclaw/hermes-kernel — budget barrel
 *
 * 导出预算判定纯函数与类型；零外部依赖。
 */

export {
  checkBudget,
  emptyBudgetUsage,
  type BudgetPolicy,
  type BudgetUsageSnapshot,
  type BudgetDecision,
  type BudgetDegradedReason,
} from "./check-budget"