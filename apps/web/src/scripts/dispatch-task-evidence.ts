/**
 * OpenClaw dispatchTask 闭环证据手动运行脚本
 *
 * 用途：在开发/CI 环境手动执行 `tsx scripts/dispatch-task-evidence.ts`
 *   输出完整证据链 trace：taskId → workflowRunId → Event → Summary
 *
 * 验证目标：
 *   TaskEnvelope.taskId = ExecutionEvent.taskId/workflowRunId
 *   = ActionReceipt.taskId/workflowRunId
 *   = ExecutionSummary.taskId/workflowRunId
 *
 * 此脚本替代昂贵的浏览器/真实 SMTP 调用，使用 mock executor 触发
 * dispatchTask 的标准事件链。
 */

import { dispatchTask, subscribeExecutionEvents } from "@hermesclaw/openclaw-adapter"
import type { ExecutionEvent } from "@hermesclaw/event-contracts"

async function main() {
  const taskId = `task-evidence-${Date.now()}`
  const workflowRunId = `wfrun-evidence-${Date.now()}`
  const actionType = "invite.email.deliver"

  console.log("═══════════════════════════════════════════════════════════════")
  console.log("OpenClaw dispatchTask 闭环证据")
  console.log("═══════════════════════════════════════════════════════════════")
  console.log(`taskId       = ${taskId}`)
  console.log(`workflowRunId= ${workflowRunId}`)
  console.log(`actionType   = ${actionType}`)
  console.log("")

  const collectedEvents: ExecutionEvent[] = []
  const unsub = subscribeExecutionEvents(taskId, (e) => collectedEvents.push(e))

  const result = await dispatchTask(
    taskId,
    workflowRunId,
    actionType,
    {
      campaignId: "camp-evidence-demo",
      tokenId: "tok-evidence-demo",
      recipientFingerprint: "fp-evidence-demo",
      outboxId: "outbox-evidence-demo",
    },
    async (input) => {
      console.log(`[executor callback] 收到 input: ${JSON.stringify(input).slice(0, 100)}...`)
      return {
        outcome: "success" as const,
        response: {
          sendId: "send-evidence-demo",
          messageId: "msg-evidence-demo",
          recipientFingerprint: input.recipientFingerprint,
        },
        receiptId: "rcpt-evidence-demo",
        idempotencyKey: "invite-email:camp-evidence-demo:tok-evidence-demo",
      }
    },
  )

  unsub()

  console.log("\n─── 事件流（OpenClaw emit） ────────────────────────────")
  for (const e of collectedEvents) {
    console.log(`  [${e.timestamp}] ${e.eventType} (${e.status})`)
    console.log(`    taskId=${e.taskId} workflowRunId=${e.workflowRunId}`)
    if (e.payload?.idempotencyKey) {
      console.log(`    idempotencyKey=${e.payload.idempotencyKey}`)
    }
    if (e.payload?.receiptId) {
      console.log(`    receiptId=${e.payload.receiptId}`)
    }
  }

  console.log("\n─── ExecutionSummary ───────────────────────────────────────")
  const summary = result.summary
  console.log(`  summaryId      = ${summary.summaryId}`)
  console.log(`  taskId         = ${summary.taskId}`)
  console.log(`  workflowRunId  = ${summary.workflowRunId}`)
  console.log(`  finalStatus    = ${summary.finalStatus}`)
  console.log(`  startedAt      = ${summary.startedAt}`)
  console.log(`  completedAt    = ${summary.completedAt}`)
  console.log(`  eventCount     = ${summary.eventCount}`)
  console.log(`  receiptHashes  = ${JSON.stringify(summary.receiptHashes)}`)

  console.log("\n─── 闭环证据一致性断言 ─────────────────────────────────────")
  const assertions: Array<[string, boolean]> = [
    [
      "TaskEnvelope.taskId == ExecutionEvent.taskId",
      collectedEvents.every((e) => e.taskId === taskId),
    ],
    [
      "TaskEnvelope.workflowRunId == ExecutionEvent.workflowRunId",
      collectedEvents.every((e) => e.workflowRunId === workflowRunId),
    ],
    ["ExecutionSummary.taskId == taskId", summary.taskId === taskId],
    [
      "ExecutionSummary.workflowRunId == workflowRunId",
      summary.workflowRunId === workflowRunId,
    ],
    ["eventCount >= 3 (started + progress + completed)", summary.eventCount >= 3],
    ["finalStatus == completed", summary.finalStatus === "completed"],
  ]

  let allPass = true
  for (const [name, pass] of assertions) {
    console.log(`  ${pass ? "✅" : "❌"} ${name}`)
    if (!pass) allPass = false
  }

  console.log("")
  console.log(allPass ? "🎉 闭环证据完整！" : "⚠️ 闭环证据缺失")
  console.log("═══════════════════════════════════════════════════════════════")

  process.exit(allPass ? 0 : 1)
}

main().catch((err) => {
  console.error("证据脚本运行失败:", err)
  process.exit(1)
})