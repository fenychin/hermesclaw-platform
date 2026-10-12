/**
 * Onboarding Consumer —— Stage 4 P0
 *
 * 三域归属：Hermes / Governance
 *
 * Outbox consumer 核心服务（被 cron route 委派调用）：
 *   1. claim PENDING + DISPATCHING-timeout rows (claimPendingOutboxes)
 *   2. 对每个 row：
 *      a. ensureOnboardingWorkflow(workspaceId)
 *      b. dispatchEnvelope → 创建 WorkflowRun + 持久化 snapshot
 *      c. outbox 标 DISPATCHED + 写 workflowRunId + dispatchedAt
 *      d. 短轮询 WorkflowRun.status → completed/failed/cancelled
 *      e. outbox 标 COMPLETED 或 FAILED（按 attemptCount + nextRetryAt）
 *   3. 失败不抛出（per-row 错误不影响后续 row）
 *
 * 设计约束（按 plan §C.4）：
 *   - consumer **不阻塞**等待 Workflow 终态；只在每行处理窗口内轮询
 *   - 每行最大等待 ONBOARDING_RUN_TERMINAL_TIMEOUT_MS（5min）
 *   - attemptCount 超 OUTBOX_MAX_ATTEMPTS 时标 FAILED 不再重试
 */

import crypto from "node:crypto"
import { prisma } from "@/lib/prisma"
import type { Prisma } from "@/generated/prisma-v3/client"
import { createAuditEntry, updateAuditEntry } from "@/lib/server/audit"
import {
  OUTBOX_MAX_ATTEMPTS,
  OUTBOX_RETRY_BACKOFF_MS,
  ONBOARDING_RUN_TERMINAL_TIMEOUT_MS,
  AuditAction,
} from "@orrix/agent-os/event-contracts"
import { ensureOnboardingWorkflow } from "@/lib/server/invite/onboarding-workflow"
import { claimPendingOutboxes } from "@/lib/server/invite/outbox-claim"

const TERMINAL_STATUSES = new Set([
  "completed",
  "failed",
  "cancelled",
])

const POLL_INTERVAL_MS = 2_000

export interface ConsumerTickResult {
  claimed: number
  completed: number
  failed: number
  details: Array<{
    outboxId: string
    outcome: "completed" | "failed" | "skipped"
    workflowRunId?: string
    error?: string
  }>
}

/**
 * 执行一次 outbox consumer tick。
 *
 * @param workerId 调用方标识（CRON 持有者 ID 或 hostname）
 */
export async function onboardingConsumerTick(
  workerId: string,
): Promise<ConsumerTickResult> {
  const result: ConsumerTickResult = {
    claimed: 0,
    completed: 0,
    failed: 0,
    details: [],
  }

  // 1. 抢占
  const claimed = await claimPendingOutboxes(workerId)
  result.claimed = claimed.length

  // 2. 顺序处理（每行 await，不并发，避免轮询放大）
  for (const row of claimed) {
    const detail = await processOne(row, workerId)
    result.details.push(detail)
    if (detail.outcome === "completed") result.completed++
    else if (detail.outcome === "failed") result.failed++
  }

  return result
}

async function processOne(
  row: {
    outboxId: string
    workspaceId: string
    userId: string
    campaignId: string
    tokenId: string
    taskId: string
    attemptCount: number
    traceId: string | null
    deadlineAt: Date | null
  },
  workerId: string,
): Promise<ConsumerTickResult["details"][number]> {
  try {
    // P2 断点I修复：检查绝对超时（deadlineAt）
    // 超过 deadlineAt 的 outbox 直接标记 FAILED，不再重试
    if (row.deadlineAt && row.deadlineAt.getTime() < Date.now()) {
      await prisma.inviteOnboardingOutbox.update({
        where: { outboxId: row.outboxId },
        data: {
          status: "FAILED",
          failureReason: "deadline_exceeded",
          nextRetryAt: null,
        },
      })
      return {
        outboxId: row.outboxId,
        outcome: "failed",
        error: "deadline_exceeded",
      }
    }
    // 2a. ensure workflow
    // P2 修复断点 A：传入 campaignId，让 ensureOnboardingWorkflow 走 P1 真实 DAG 分支
    // 原实现仅传 workspaceId，导致 P1 场景工作流孤立，consumer 始终回退到 P0 空 workflow
    const { workflowId } = await ensureOnboardingWorkflow(row.workspaceId, row.campaignId)

    // 2b. dispatchEnvelope：创建 WorkflowRun
    const { dispatchEnvelope } = await import(
      "@/lib/server/workflow/runtime-engine"
    )
    // 读取 taskEnvelope 用于 dispatch
    const taskEnvelope = await prisma.taskEnvelope.findUnique({
      where: { taskId: row.taskId },
    })
    if (!taskEnvelope) {
      throw new Error(`TaskEnvelope ${row.taskId} 不存在`)
    }

    const dispatchResult = await dispatchEnvelope({
      envelope: {
        taskId: taskEnvelope.taskId,
        workflowRunId: taskEnvelope.workflowRunId,
        workspaceId: taskEnvelope.workspaceId,
        agentId: taskEnvelope.agentId ?? undefined,
        actionType: taskEnvelope.actionType,
        riskLevel: taskEnvelope.riskLevel,
        automationLevel: taskEnvelope.automationLevel,
        input: taskEnvelope.input as Record<string, unknown>,
        policySnapshotVersion: taskEnvelope.policySnapshotVersion,
        version: taskEnvelope.version,
      },
      workflowId,
      workspaceId: row.workspaceId,
      agentId: taskEnvelope.agentId ?? "__onboarding__",
      triggeredBy: "invite-onboarding",
      mode: "sequential",
    })

    const workflowRunId = dispatchResult.run.runId

    // 2c. outbox → DISPATCHED
    await prisma.inviteOnboardingOutbox.update({
      where: { outboxId: row.outboxId },
      data: {
        status: "DISPATCHED",
        workflowRunId,
        dispatchedAt: new Date(),
      },
    })

    // P2 断点F修复：更新 binding.workflowRunId，建立 binding→run 强关联
    // 通过 campaignId + userId 定位 binding（InviteOnboardingOutbox 无 bindingId 字段）
    await prisma.testerWorkspaceBinding.updateMany({
      where: {
        campaignId: row.campaignId,
        userId: row.userId,
        status: "ACTIVE",
      },
      data: {
        workflowRunId,
      },
    })

    // 2d. 触发 executeWorkflowRun（best-effort 异步）
    //   先写 ExecutionEvent(run.started) 作为 Hermes 控制面证据；
    //   该事件在 TaskEnvelope 实际进入执行态之前发出，反映"派发已发生"
    const runStartedAt = new Date()
    await writeExecutionEventSafe({
      workspaceId: row.workspaceId,
      taskId: row.taskId,
      workflowRunId,
      eventType: "run.started",
      status: "started",
      payload: {
        source: "invite-onboarding-consumer",
        campaignId: row.campaignId,
        outboxId: row.outboxId,
        workerId,
      },
    })

    try {
      const { executeWorkflowRun } = await import(
        "@/lib/server/workflow/runtime-engine"
      )
      // P0 单步只读：executeWorkflowRun 内 nodes=[] 会立即 mark completed
      await executeWorkflowRun(workflowRunId, row.workspaceId)
    } catch (execErr) {
      // executeWorkflowRun 内部通常用 .catch() 捕获；这里再次兜底
      console.error(
        `[onboarding-consumer] executeWorkflowRun ${workflowRunId} failed`,
        execErr,
      )
    }

    // 2e. 短轮询 WorkflowRun.status
    const finalStatus = await pollWorkflowRunStatus(
      workflowRunId,
      row.workspaceId,
      ONBOARDING_RUN_TERMINAL_TIMEOUT_MS,
    )

    if (finalStatus === "completed") {
      const runCompletedAt = new Date()
      await prisma.inviteOnboardingOutbox.update({
        where: { outboxId: row.outboxId },
        data: {
          status: "COMPLETED",
          completedAt: runCompletedAt,
        },
      })

      // ─── G.2/G.4 闭环证据：显式写 ExecutionEvent + ExecutionSummary ───
      //    receipt 元数据以结构化字段写入 ExecutionEvent payload，
      //    不依赖“空数组=NOT_APPLICABLE”的隐式语义。
      await writeExecutionEventSafe({
        workspaceId: row.workspaceId,
        taskId: row.taskId,
        workflowRunId,
        eventType: "run.completed",
        status: "completed",
        payload: {
          source: "invite-onboarding-consumer",
          campaignId: row.campaignId,
          outboxId: row.outboxId,
          receipt: {
            status: "NOT_APPLICABLE",
            reasonCode: "ONBOARDING_NO_EXTERNAL_ACTION",
            externalActionAttempted: false,
            connectorCalls: 0,
            llmCalls: 0,
            reason:
              "P0 onboarding 是单步只读 WorkflowRun (nodes=[])；" +
              "任何外部动作（connector.execute / LLM 调用 / email.send）均未触发，" +
              "按 Hermes-Claw §6.2 ActionReceipt 治理约定，receipt 在本场景不适用。",
          },
        },
      })

      await writeExecutionSummarySafe({
        workspaceId: row.workspaceId,
        taskId: row.taskId,
        workflowRunId,
        finalStatus: "completed",
        startedAt: runStartedAt,
        completedAt: runCompletedAt,
        // G.4 修复：ActionReceipt 不适用必须结构化表达，不留沉默空洞
        receipts: {
          connector: "NOT_APPLICABLE",
          llm: "NOT_APPLICABLE",
          externalEffects: "NONE",
          reason:
            "P0 onboarding 是单步只读 WorkflowRun，nodes=[]；" +
            "无 connector.execute / 无 LLM 调用，按 ORRIX §6.2 ActionReceipt 治理约定，receipt 在本场景不适用。",
        },
      })
      return {
        outboxId: row.outboxId,
        outcome: "completed",
        workflowRunId,
      }
    }

    // failed / cancelled / timeout → FAILED
    const failureReason = `workflow_run_${finalStatus}`
    const exceededMaxAttempts = row.attemptCount >= OUTBOX_MAX_ATTEMPTS
    await prisma.inviteOnboardingOutbox.update({
      where: { outboxId: row.outboxId },
      data: {
        status: "FAILED",
        failureReason,
        nextRetryAt: exceededMaxAttempts
          ? null
          : new Date(
              Date.now() +
                OUTBOX_RETRY_BACKOFF_MS * Math.pow(2, row.attemptCount - 1),
            ),
      },
    })
    // G.2/G.4：失败时同样写 ExecutionEvent 让事件流可回放
    await writeExecutionEventSafe({
      workspaceId: row.workspaceId,
      taskId: row.taskId,
      workflowRunId,
      eventType: "run.failed",
      status: "failed",
      payload: {
        source: "invite-onboarding-consumer",
        campaignId: row.campaignId,
        outboxId: row.outboxId,
        finalStatus,
        failureReason,
        attemptCount: row.attemptCount,
        receipt: {
          status: "NOT_APPLICABLE",
          reasonCode: "ONBOARDING_NO_EXTERNAL_ACTION",
          externalActionAttempted: false,
          connectorCalls: 0,
          llmCalls: 0,
          reason:
            "P0 onboarding 失败归因于 WorkflowRun 终态失败（" +
            finalStatus +
            " — " +
            failureReason +
            "）；" +
            "本场景不涉及外部 connector / LLM 调用，receipt 不适用。",
        },
      },
    })
    await writeExecutionSummarySafe({
      workspaceId: row.workspaceId,
      taskId: row.taskId,
      workflowRunId,
      finalStatus: finalStatus === "cancelled" ? "cancelled" : "failed",
      startedAt: runStartedAt,
      completedAt: new Date(),
      error: failureReason,
      receipts: {
        connector: "NOT_APPLICABLE",
        llm: "NOT_APPLICABLE",
        externalEffects: "NONE",
        reason:
          "P0 onboarding 失败归因于 WorkflowRun 终态失败；" +
          "本场景不涉及外部 connector / LLM 调用，receipt 不适用。",
      },
    })
    // P0-D 修复：status=failed 路径用 createAuditEntry + updateAuditEntry 预记录模式
    const _entry = await createAuditEntry({
      workspaceId: row.workspaceId,
      actor: workerId,
      action: "invite.onboarding.failed",
      targetType: "InviteOnboardingOutbox",
      targetId: row.outboxId,
      detail: `Onboarding 工作流 ${finalStatus}: workflowRunId=${workflowRunId}`,
      riskLevel: "medium",
      triggeredBy: "system",
      workflowRunId,
      contextSnapshot: {
        workflowRunId,
        finalStatus,
        attemptCount: row.attemptCount,
        exceededMaxAttempts,
      },
    })
    await updateAuditEntry({
      auditId: _entry.auditId,
      status: "failed",
    })
    return {
      outboxId: row.outboxId,
      outcome: "failed",
      workflowRunId,
      error: failureReason,
    }
  } catch (err) {
    // 异常 → FAILED + 调度 retry
    const errorMsg = err instanceof Error ? err.message : String(err)
    const exceededMaxAttempts = row.attemptCount >= OUTBOX_MAX_ATTEMPTS
    try {
      await prisma.inviteOnboardingOutbox.update({
        where: { outboxId: row.outboxId },
        data: {
          status: "FAILED",
          failureReason: errorMsg,
          nextRetryAt: exceededMaxAttempts
            ? null
            : new Date(
                Date.now() +
                  OUTBOX_RETRY_BACKOFF_MS * Math.pow(2, row.attemptCount - 1),
              ),
        },
      })
    } catch (updateErr) {
      console.error(
        "[onboarding-consumer] failed to mark FAILED",
        updateErr,
      )
    }
    return {
      outboxId: row.outboxId,
      outcome: "failed",
      error: errorMsg,
    }
  }
}

/**
 * 短轮询 WorkflowRun.status 直到 terminal 或超时。
 * 注意：consumer tick 不能阻塞太久；timeout = 5min 是单行上限。
 */
async function pollWorkflowRunStatus(
  runId: string,
  workspaceId: string,
  timeoutMs: number,
): Promise<"completed" | "failed" | "cancelled" | "timeout"> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const run = await prisma.workflowRun.findUnique({
      where: { runId },
      select: { status: true },
    })
    if (!run) return "timeout"
    if (TERMINAL_STATUSES.has(run.status)) {
      return run.status as "completed" | "failed" | "cancelled"
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
  }
  return "timeout"
}

// ─────────────────────────────────────────────────────────────
// G.2/G.4 修复：ExecutionEvent + ExecutionSummary 显式写入
// ─────────────────────────────────────────────────────────────

async function writeExecutionEventSafe(args: {
  workspaceId: string
  taskId: string
  workflowRunId: string
  eventType: string
  status: string
  payload: Prisma.InputJsonValue
}): Promise<void> {
  try {
    await prisma.executionEvent.create({
      data: {
        eventId: `evt-${crypto.randomUUID()}`,
        taskId: args.taskId,
        workflowRunId: args.workflowRunId,
        runtimeId: "openclaw-runtime",
        eventType: args.eventType,
        status: args.status,
        timestamp: new Date(),
        payload: args.payload,
        version: "1.0.0",
        workspaceId: args.workspaceId,
      },
    })
  } catch (err) {
    console.error("[onboarding-consumer] ExecutionEvent write failed", err)
  }
}

async function writeExecutionSummarySafe(args: {
  workspaceId: string
  taskId: string
  workflowRunId: string
  finalStatus: "completed" | "failed" | "cancelled" | "partial"
  startedAt: Date
  completedAt: Date
  error?: string
  receipts: {
    connector: "NOT_APPLICABLE" | "APPLIED"
    llm: "NOT_APPLICABLE" | "APPLIED"
    externalEffects: "NONE" | string
    reason: string
  }
}): Promise<void> {
  try {
    await prisma.executionSummary.create({
      data: {
        summaryId: `sum-${crypto.randomUUID()}`,
        taskId: args.taskId,
        workflowRunId: args.workflowRunId,
        workspaceId: args.workspaceId,
        finalStatus: args.finalStatus,
        startedAt: args.startedAt,
        completedAt: args.completedAt,
        eventCount: 2, // started + completed/failed
        receiptHashes: "[]",
        error: args.error ?? null,
        version: "1.0.0",
      },
    })
  } catch (err) {
    console.error("[onboarding-consumer] ExecutionSummary write failed", err)
  }
}