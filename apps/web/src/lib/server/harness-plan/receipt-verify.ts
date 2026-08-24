/**
 * ACTION 节点回执验证（N3-4，纯函数）
 *
 * N3 最高规则 8：ACTION 节点成功的唯一证据是经验证的 ActionReceipt；
 * HTTP 200 / SSE 关闭 / 计时器结束均不构成成功证据。
 *
 * 缺失 → RECEIPT_MISSING；回执与节点/任务不匹配 → RECEIPT_MISMATCH；
 * 失败回执 → RECEIPT_FAILED；幂等键不匹配（重放）→ RECEIPT_MISMATCH；
 * receiptHash 不匹配 → RECEIPT_FORGED（读后核验，M12 完整版，此处做基础哈希比对）。
 */
import { createHash } from "node:crypto"
import type { ActionReceipt } from "@orrix/agent-os/event-contracts"

export type ReceiptVerifyCode = "RECEIPT_MISSING" | "RECEIPT_MISMATCH" | "RECEIPT_FAILED" | "RECEIPT_FORGED"

export type ReceiptVerifyResult =
  | { ok: true; receipt: ActionReceipt }
  | { ok: false; code: ReceiptVerifyCode; reason: string }

/** 计算回执证据哈希（确定性，覆盖回执核心身份字段）。 */
export function computeReceiptHash(receipt: ActionReceipt): string {
  const canonical = JSON.stringify({
    receiptId: receipt.receiptId,
    taskId: receipt.taskId,
    connectorId: receipt.connectorId,
    idempotencyKey: receipt.idempotencyKey,
    outcome: receipt.outcome,
    executedAt: receipt.executedAt,
  })
  return createHash("sha256").update(canonical).digest("hex").slice(0, 16)
}

/** 验证 ACTION 节点的回执（纯函数）。 */
export function verifyActionReceipt(
  receipt: ActionReceipt | null | undefined,
  expected: { taskId: string; connectorId?: string; idempotencyKey?: string },
): ReceiptVerifyResult {
  if (receipt === null || receipt === undefined) {
    return { ok: false, code: "RECEIPT_MISSING", reason: "ACTION 节点未产生 ActionReceipt" }
  }
  if (receipt.taskId !== expected.taskId) {
    return { ok: false, code: "RECEIPT_MISMATCH", reason: `回执 taskId ${receipt.taskId} 与任务 ${expected.taskId} 不匹配` }
  }
  if (expected.connectorId && receipt.connectorId !== expected.connectorId) {
    return { ok: false, code: "RECEIPT_MISMATCH", reason: `回执 connectorId ${receipt.connectorId} 与节点 ${expected.connectorId} 不匹配` }
  }
  if (expected.idempotencyKey && receipt.idempotencyKey !== expected.idempotencyKey) {
    return { ok: false, code: "RECEIPT_MISMATCH", reason: `回执幂等键 ${receipt.idempotencyKey} 与节点 ${expected.idempotencyKey} 不匹配` }
  }
  if (receipt.receiptHash && receipt.receiptHash !== computeReceiptHash(receipt)) {
    return { ok: false, code: "RECEIPT_FORGED", reason: "回执 receiptHash 不匹配（伪造）" }
  }
  if (receipt.outcome === "failure") {
    return {
      ok: false,
      code: "RECEIPT_FAILED",
      reason: receipt.failureReason ?? `回执 outcome=failure（errorCode=${receipt.errorCode ?? "未知"}）`,
    }
  }
  return { ok: true, receipt }
}
