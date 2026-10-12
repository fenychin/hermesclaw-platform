/**
 * P3：IM /task 任务下发处理
 *
 * 复用 dispatchTaskFromChat 聊天派发闭环（意图分类 → 门禁 → 交付计划 →
 * Task → WorkflowRun → 审计），绕过 Web RBAC 与 session actor 依赖
 * （actorFromSession 无 session 时安全降级 "system"，不抛错）。
 *
 * 回复文案按派发结果分支：
 * - dispatched（running/pending）：受理回执 + 任务/运行 ID，并启动进度 watcher
 * - blocked + checkpointId（L3）：审批卡片文案，指引 /approve、/reject
 * - blocked 无 checkpoint（L4）：拒绝文案，指引 Web 端人工发起
 * - answer：问答类提示，引导去掉 /task 前缀直接对话
 *
 * 入站消息终态：成功路径（含出站失败）由本服务 complete；
 * 异常路径尽力发送错误文案后 fail。
 *
 * @module apps/web
 */
import { logger } from "@/lib/logger"
import { sendChannelReply } from "./outbound"
import type { ImChannelCredentials } from "./channel-accounts"
import { completeInboundMessage, failInboundMessage } from "./inbound-messages"
import {
  dispatchTaskFromChat,
  TaskDispatchError,
  type DispatchTaskResult,
} from "../task-dispatch-service"
import { watchTaskProgress } from "./task-push-watcher"

export interface HandleTaskDispatchInput {
  inboundId: string
  channel: string
  messageId: string
  traceId: string | null
  credentials: ImChannelCredentials
  receiveIdType: "chat_id" | "open_id"
  target: string
  workspaceId: string
  userId: string
  taskText: string
}

export interface HandleTaskDispatchResult {
  ok: boolean
  replySent: boolean
  error?: string
}

const ANSWER_HINT_TEXT =
  "💡 该请求被识别为问答类。/task 用于下发可交付任务；如需直接对话，去掉 /task 前缀发送消息即可。"

function formatAccepted(result: DispatchTaskResult): string {
  const statusLine = result.status === "running" ? "已开始执行" : "已创建，等待调度"
  return [
    "✅ 任务已受理",
    `· 任务ID: ${result.taskId ?? "-"}`,
    result.workflowRunId ? `· 运行ID: ${result.workflowRunId}` : null,
    `· 状态: ${statusLine}`,
    "完成后将通过此会话通知执行结果。",
  ]
    .filter((line): line is string => line !== null)
    .join("\n")
}

function formatBlocked(result: DispatchTaskResult): string {
  if (result.checkpointId) {
    return [
      "⏸ 该任务需要审批后才能执行",
      `· 审批ID: ${result.checkpointId}`,
      `· 风险等级: ${result.riskLevel}`,
      result.plan?.blockReason ? `· 原因: ${result.plan.blockReason}` : null,
      "",
      `回复 /approve ${result.checkpointId} 批准，或 /reject ${result.checkpointId} 拒绝。`,
    ]
      .filter((line): line is string => line !== null)
      .join("\n")
  }
  return `🚫 ${result.plan?.blockReason || "该请求风险等级过高，禁止系统自动执行，请到 Web 端人工发起。"}`
}

export async function handleTaskDispatch(
  input: HandleTaskDispatchInput
): Promise<HandleTaskDispatchResult> {
  try {
    const result = await dispatchTaskFromChat({
      inputText: input.taskText,
      workspaceId: input.workspaceId,
      userId: input.userId,
      traceId: input.traceId ?? undefined,
    })

    let text: string
    if (result.dispatched) {
      text = formatAccepted(result)
    } else if (result.status === "answer") {
      text = ANSWER_HINT_TEXT
    } else if (result.status === "blocked") {
      text = formatBlocked(result)
    } else {
      text = "⚠️ 任务下发未完成，请稍后重试。"
    }

    if (result.dispatched && result.workflowRunId) {
      watchTaskProgress({
        channel: input.channel,
        credentials: input.credentials,
        receiveIdType: input.receiveIdType,
        target: input.target,
        workspaceId: input.workspaceId,
        taskId: result.taskId,
        runId: result.workflowRunId,
      })
    }

    const reply = await sendChannelReply({
      channel: input.channel,
      credentials: input.credentials,
      receiveIdType: input.receiveIdType,
      target: input.target,
      text,
    })
    if (!reply.ok) {
      logger.warn("[im/task-dispatch] 任务受理回复出站失败", {
        inboundId: input.inboundId,
        channel: input.channel,
        error: reply.error,
      })
    }
    await completeInboundMessage(input.inboundId)
    return { ok: true, replySent: reply.ok, error: reply.ok ? undefined : reply.error }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error("[im/task-dispatch] 任务下发失败", {
      inboundId: input.inboundId,
      workspaceId: input.workspaceId,
      error: message,
    })
    let noticeSent = false
    const text =
      err instanceof TaskDispatchError
        ? `⚠️ 任务下发失败：${err.message}`
        : "⚠️ 任务下发时出现问题，请稍后重试。"
    try {
      noticeSent = (
        await sendChannelReply({
          channel: input.channel,
          credentials: input.credentials,
          receiveIdType: input.receiveIdType,
          target: input.target,
          text,
        })
      ).ok
    } catch {
      // 出站失败不再重试，入站消息标记失败即可
    }
    await failInboundMessage(input.inboundId, err).catch(() => {})
    return { ok: false, replySent: noticeSent, error: message }
  }
}
