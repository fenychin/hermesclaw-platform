/**
 * Case Signal 接收、去重、按类型分发（N4-3）
 *
 * Signal 是外部事件（审批决定/客户回复/Timer/回调）。本文件做「去重 + 映射到
 * CaseTransition」，实际的状态推进由 Core 的 advanceCase 执行（Epoch 执行器不推进 Case）。
 */
import { dedup } from "./idempotency"
import type { CaseTransition } from "./case-service"

export type SignalType = "approval" | "external" | "timeout" | "callback"

export interface CaseSignal {
  signalId: string
  caseId: string
  type: SignalType
  idempotencyKey: string
  payload: Record<string, unknown>
}

export interface SignalDispatchResult {
  /** 是否重复（幂等去重命中）。 */
  deduped: boolean
  /** 映射到的 CaseTransition；null 表示需 Core 评估（如 timeout）。 */
  transition: CaseTransition | null
  reason?: string
}

/** 按 Signal 类型 + payload 分发到 CaseTransition。 */
export function handleSignal(signal: CaseSignal, seen: Set<string>): SignalDispatchResult {
  if (dedup(seen, signal.idempotencyKey)) {
    return { deduped: true, transition: null, reason: "DUPLICATE_SIGNAL" }
  }

  switch (signal.type) {
    case "approval": {
      const approved = signal.payload.approved === true
      return approved
        ? { deduped: false, transition: "approval_approved" }
        : { deduped: false, transition: "cancel", reason: "APPROVAL_REJECTED" }
    }
    case "external":
      return { deduped: false, transition: "external_received" }
    case "callback":
      return { deduped: false, transition: "external_received" }
    case "timeout":
      // 超时需 Core 评估（可能 cancel / fail），不由 Signal 直接推进
      return { deduped: false, transition: null, reason: "TIMEOUT_NEEDS_CORE_EVALUATION" }
  }
}
