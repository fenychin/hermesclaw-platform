/**
 * Case 幂等键与去重（N4-2）
 *
 * 任何可能重复执行的路径（Signal 重复投递、Timer 重复触发、审批回调重放）
 * 必须有幂等键与去重。
 */
import { createHash } from "node:crypto"

/** 生成幂等键（确定性，sha256 前 16 位）。 */
export function idempotencyKey(...parts: Array<string | number>): string {
  return createHash("sha256").update(parts.join(":")).digest("hex").slice(0, 16)
}

/** 去重：seen 集合命中返回 true（重复），否则加入集合返回 false（首次）。 */
export function dedup<T>(seen: Set<T>, key: T): boolean {
  if (seen.has(key)) return true
  seen.add(key)
  return false
}

/** Signal 幂等键（signalId + type + payload 指纹）。 */
export function signalIdempotencyKey(signalId: string, type: string, payloadHash: string): string {
  return idempotencyKey(signalId, type, payloadHash)
}

/** Timer 幂等键（caseId + type=timeout + deadline）。 */
export function timerIdempotencyKey(caseId: string, deadline: string): string {
  return idempotencyKey(caseId, "timeout", deadline)
}

/** 审批回调幂等键（caseId + approvalRef）。 */
export function approvalIdempotencyKey(caseId: string, approvalRef: string): string {
  return idempotencyKey(caseId, "approval", approvalRef)
}
