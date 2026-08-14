/**
 * Case 状态机（N4-2）
 *
 * Case 状态迁移由 ORRIX Core 决策触发（事件/审批/评估结论），Epoch 执行器禁止自行推进。
 * 本文件是纯函数状态机：advanceCase 校验迁移合法性，非法迁移抛 CaseTransitionError。
 * 状态迁移的持久化/审计由编排层（case-service 的 DB 写函数）负责。
 */
export const CASE_STATUS = [
  "DRAFT",
  "ACTIVE",
  "WAITING_EXTERNAL",
  "WAITING_APPROVAL",
  "AT_RISK",
  "COMPENSATING",
  "COMPLETED",
  "CANCELLED",
  "FAILED",
] as const
export type CaseStatus = (typeof CASE_STATUS)[number]

/** 迁移触发源（Signal 类型 / Core 决策）。 */
export type CaseTransition =
  | "activate"             // Core 决策：首 Epoch 编译成功
  | "await_approval"       // Core 决策：Epoch 含审批门
  | "await_external"       // Core 决策：Epoch 需外部输入
  | "approval_approved"    // approval Signal（approved）
  | "external_received"    // external Signal
  | "convergence_blocked"  // Core 决策：Epoch 收敛 blocked
  | "compensate_needed"    // Core 决策：需补偿
  | "complete"             // Core 决策：终态收敛 complete
  | "cancel"               // Core 决策：取消
  | "fail"                 // Core 决策：不可恢复错误

export class CaseTransitionError extends Error {
  constructor(from: CaseStatus, transition: CaseTransition, message: string) {
    super(`非法 Case 状态迁移 ${from} --${transition}--> ?: ${message}`)
    this.name = "CaseTransitionError"
  }
}

/** 合法迁移表（从 → 迁移 → 到）。 */
const TRANSITIONS: Record<CaseStatus, Partial<Record<CaseTransition, CaseStatus>>> = {
  DRAFT: {
    activate: "ACTIVE",
    cancel: "CANCELLED",
    fail: "FAILED",
  },
  ACTIVE: {
    await_approval: "WAITING_APPROVAL",
    await_external: "WAITING_EXTERNAL",
    convergence_blocked: "AT_RISK",
    complete: "COMPLETED",
    cancel: "CANCELLED",
    fail: "FAILED",
  },
  WAITING_EXTERNAL: {
    external_received: "ACTIVE",
    cancel: "CANCELLED",
    fail: "FAILED",
  },
  WAITING_APPROVAL: {
    approval_approved: "ACTIVE",
    cancel: "CANCELLED",
    fail: "FAILED",
  },
  AT_RISK: {
    compensate_needed: "COMPENSATING",
    complete: "COMPLETED",
    cancel: "CANCELLED",
    fail: "FAILED",
  },
  COMPENSATING: {
    complete: "COMPLETED",
    cancel: "CANCELLED",
    fail: "FAILED",
  },
  COMPLETED: {},
  CANCELLED: {},
  FAILED: {},
}

/** 终态集合（不可再迁移）。 */
export const TERMINAL_STATUSES: ReadonlySet<CaseStatus> = new Set(["COMPLETED", "CANCELLED", "FAILED"])

/** 校验并返回迁移后的状态（纯函数，非法迁移抛 CaseTransitionError）。 */
export function advanceCase(from: CaseStatus, transition: CaseTransition): CaseStatus {
  const next = TRANSITIONS[from]?.[transition]
  if (next === undefined) {
    throw new CaseTransitionError(from, transition, "无此迁移边")
  }
  return next
}
