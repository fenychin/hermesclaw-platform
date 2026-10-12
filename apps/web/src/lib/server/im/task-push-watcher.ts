/**
 * P3：任务执行进度 IM 推送 watcher
 *
 * 背景：Hermes 执行链（executeWorkflowRun）完成时仅回写 WorkflowRun + AuditLog +
 * ExecutionSummary，不更新 Task 状态，也没有可外部订阅的事件总线钩子（事件总线仅
 * OpenClaw adapter 路径使用）。因此 IM 侧采用 fire-and-forget 轮询 watcher：
 * 任务下发成功后启动，轮询 WorkflowRun 状态直至终态，并把结果推送回来源 IM 会话。
 *
 * 设计要点：
 * - runId 级 in-flight 去重：同一 run 只有一个 watcher（审批批准恢复执行时重复触发安全）
 * - waiting 状态只推送一次，恢复执行后继续轮询
 * - 最长监控 15 分钟：超时推送提示后退出，不阻塞不泄漏
 * - completed 时联动 Task 状态置 DONE（原执行链不做 Task 联动，此处补齐 IM 场景闭环）
 * - 推送失败仅记日志，不影响监控与主流程
 *
 * @module apps/web
 */
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { sendChannelReply } from "./outbound"
import type { ImChannelCredentials } from "./channel-accounts"

export interface TaskWatchInput {
  channel: string
  credentials: ImChannelCredentials
  receiveIdType: "chat_id" | "open_id"
  target: string
  workspaceId: string
  taskId: string | null
  runId: string
}

const WATCH_POLL_INTERVAL_MS = 5_000
const WATCH_MAX_DURATION_MS = 15 * 60 * 1000
const PUSH_SUMMARY_LIMIT = 500

const watching = new Set<string>()

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function push(input: TaskWatchInput, text: string): Promise<void> {
  try {
    const res = await sendChannelReply({
      channel: input.channel,
      credentials: input.credentials,
      receiveIdType: input.receiveIdType,
      target: input.target,
      text,
    })
    if (!res.ok) {
      logger.warn("[im/task-push-watcher] 状态推送出站失败", {
        runId: input.runId,
        channel: input.channel,
        error: res.error,
      })
    }
  } catch (err) {
    logger.error("[im/task-push-watcher] 状态推送异常", {
      runId: input.runId,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

function summarizeOutput(outputContext: unknown): string {
  if (!outputContext || typeof outputContext !== "object") {
    return "详见 Web 端运行详情。"
  }
  const entries = Object.entries(outputContext as Record<string, unknown>)
  if (entries.length === 0) {
    return "详见 Web 端运行详情。"
  }
  const text = entries
    .map(([node, output]) => `${node}: ${JSON.stringify(output)}`)
    .join("；")
  return text.length > PUSH_SUMMARY_LIMIT
    ? `${text.slice(0, PUSH_SUMMARY_LIMIT)}…`
    : text
}

async function pollTaskProgress(input: TaskWatchInput): Promise<void> {
  const deadline = Date.now() + WATCH_MAX_DURATION_MS
  let waitingNotified = false

  while (Date.now() < deadline) {
    await sleep(WATCH_POLL_INTERVAL_MS)

    const run = await prisma.workflowRun.findUnique({
      where: { runId: input.runId },
      select: { status: true, outputContext: true, errorMessage: true },
    })
    if (!run) {
      logger.warn("[im/task-push-watcher] WorkflowRun 不存在，停止监控", {
        runId: input.runId,
      })
      return
    }

    if (run.status === "waiting" && !waitingNotified) {
      waitingNotified = true
      await push(
        input,
        `⏸ 任务进入等待状态（可能需要人工或审批介入），恢复执行后会继续在此通知。\n· 运行ID: ${input.runId}`
      )
      continue
    }

    if (run.status === "completed") {
      if (input.taskId) {
        await prisma.task
          .updateMany({
            where: { id: input.taskId, workspaceId: input.workspaceId },
            data: { status: "DONE" },
          })
          .catch((err) => {
            logger.warn("[im/task-push-watcher] Task 状态联动失败", {
              taskId: input.taskId,
              runId: input.runId,
              error: err instanceof Error ? err.message : String(err),
            })
          })
      }
      await push(
        input,
        `✅ 任务执行完成\n· 任务ID: ${input.taskId ?? "-"}\n· 结果: ${summarizeOutput(run.outputContext)}`
      )
      return
    }

    if (run.status === "failed") {
      await push(
        input,
        `❌ 任务执行失败\n· 任务ID: ${input.taskId ?? "-"}\n· 原因: ${run.errorMessage || "详见 Web 端运行详情"}`
      )
      return
    }

    if (run.status === "cancelled") {
      await push(input, `🚫 任务已取消\n· 任务ID: ${input.taskId ?? "-"}`)
      return
    }

    // pending / running：继续轮询
  }

  await push(
    input,
    `ℹ️ 任务仍在执行中（已监控 15 分钟），后续结果请到 Web 端查看。\n· 运行ID: ${input.runId}`
  )
}

/** 启动任务进度监控（fire-and-forget；同一 runId 重复调用安全） */
export function watchTaskProgress(input: TaskWatchInput): void {
  if (watching.has(input.runId)) {
    return
  }
  watching.add(input.runId)
  void pollTaskProgress(input)
    .catch((err) => {
      logger.error("[im/task-push-watcher] 监控循环未捕获异常", {
        runId: input.runId,
        error: err instanceof Error ? err.message : String(err),
      })
    })
    .finally(() => {
      watching.delete(input.runId)
    })
}
