/**
 * Action Receipt Writer — SearchActionReceipt 生成器
 *
 * 三域原则第二域：OpenClaw Execution Runtime。
 * 将引擎执行结果转换为 event-contracts 中定义的 SearchActionReceipt。
 */

import type {
  SearchActionReceipt,
  SearchEngineType,
  SearchFailureReason,
  SearchTaskEnvelope,
} from "@hermesclaw/event-contracts"
import { SEARCH_CONTRACT_VERSION } from "@hermesclaw/event-contracts"
import type { ReceiptWriter, WriteReceiptParams } from "./types"

export function createReceiptWriter(): ReceiptWriter {
  return {
    writeReceipt(params) {
      const receipt: SearchActionReceipt = {
        receiptId: `rcpt-${crypto.randomUUID()}`,
        taskId: params.task.taskId,
        workflowRunId: params.task.workflowRunId,
        engineType: params.engineType,
        outcome: params.outcome,
        executedAt: new Date().toISOString(),
        sourceUrls: params.sourceUrls,
        screenshot: params.screenshot,
        htmlSnapshot: params.htmlSnapshot,
        failureReason: params.failureReason,
        errorMessage: params.errorMessage,
        durationMs: params.durationMs,
        version: SEARCH_CONTRACT_VERSION,
      }
      return receipt
    },
  }
}

export { type SearchEngineType, type SearchFailureReason, type SearchTaskEnvelope }
