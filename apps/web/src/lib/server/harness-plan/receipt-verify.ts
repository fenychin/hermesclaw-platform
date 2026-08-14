/**
 * ACTION 节点回执验证（N3-4，纯函数）
 *
 * N3 最高规则 8：ACTION 节点成功的唯一证据是经验证的 ActionReceipt；
 * HTTP 200 / SSE 关闭 / 计时器结束均不构成成功证据。
 *
 * 缺失 → RECEIPT_MISSING；回执与节点/任务不匹配 → RECEIPT_MISMATCH；
 * 失败回执 → RECEIPT_FAILED。（伪造检测依赖 receiptHash 读后核验，M12 议题，N3 不实现。）
 */
import type { ActionReceipt } from "@hermesclaw/event-contracts"

export type ReceiptVerifyCode = "RECEIPT_MISSING" | "RECEIPT_MISMATCH" | "RECEIPT_FAILED"

export type ReceiptVerifyResult =
  | { ok: true; receipt: ActionReceipt }
  | { ok: false; code: ReceiptVerifyCode; reason: string }

/** 验证 ACTION 节点的回执（纯函数）。 */
export function verifyActionReceipt(
  receipt: ActionReceipt | null | undefined,
  expected: { taskId: string; connectorId?: string },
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
  if (receipt.outcome === "failure") {
    return {
      ok: false,
      code: "RECEIPT_FAILED",
      reason: receipt.failureReason ?? `回执 outcome=failure（errorCode=${receipt.errorCode ?? "未知"}）`,
    }
  }
  return { ok: true, receipt }
}
