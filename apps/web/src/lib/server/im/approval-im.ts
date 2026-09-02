/**
 * P3：IM 审批决策处理（/approve、/reject）
 *
 * 直接调用 decideApprovalCheckpoint（复用幂等/过期/多签/L3-L4 门禁逻辑），
 * 绕过 Web RBAC 与 session actor。安全约束：
 * - 仅允许同 workspace 的审批：跨空间直接拒绝（防越权审批）
 * - actor 取绑定用户 email（与 Web 端审计口径一致），缺失时回退 im-user:<userId>
 * - IM 命令本身即显式确认 → confirmed: true（L4 仍被 checkAutomationGate 硬拒绝）
 * - 多签名单校验由 decideApprovalCheckpoint 内部处理（UnauthorizedSignerError）
 *
 * 批准后如关联 WorkflowRun，启动进度 watcher（恢复执行 → waiting/终态推送回 IM）。
 *
 * @module apps/web
 */
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { sendChannelReply } from "./outbound"
import type { ImChannelCredentials } from "./channel-accounts"
import { completeInboundMessage, failInboundMessage } from "./inbound-messages"
import {
  decideApprovalCheckpoint,
  ApprovalNotFoundError,
  ApprovalAlreadyDecidedError,
  ApprovalExpiredError,
  UnauthorizedSignerError,
  ApprovalConfirmationRequiredError,
} from "../approval"
import { checkAutomationGate } from "../guardrail"
import { writeAuditLog } from "../audit"
import { watchTaskProgress } from "./task-push-watcher"

export type ImApprovalDecision = "approved" | "rejected"

export interface HandleApprovalDecisionInput {
  inboundId: string
  channel: string
  messageId: string
  traceId: string | null
  credentials: ImChannelCredentials
  receiveIdType: "chat_id" | "open_id"
  target: string
  workspaceId: string
  userId: string
  checkpointId: string
  decision: ImApprovalDecision
  reason?: string
}

export interface HandleApprovalDecisionResult {
  ok: boolean
  replySent: boolean
  error?: string
}

const L4_HINT_TEXT =
  "该审批涉及 L4 级动作，禁止通过 IM 自动批准，请到 Web 端处理。"

function formatDecided(
  decision: ImApprovalDecision,
  decided: { decision: string; signedList?: string[]; requiredSigners?: string[] }
): string {
  if (decided.decision === "approved") {
    return "✅ 审批已通过，关联任务将继续执行。"
  }
  if (decided.decision === "rejected") {
    return "🚫 已拒绝该审批，关联工作流将取消。"
  }
  // 仍为 pending：多签场景部分签字
  const required = Array.isArray(decided.requiredSigners)
    ? decided.requiredSigners.length
    : 0
  if (required > 0) {
    const signed = Array.isArray(decided.signedList) ? decided.signedList.length : 0
    return `🖊 已记录你的${decision === "approved" ? "同意" : "意见"}（${signed}/${required}），等待其余审批人处理。`
  }
  return "已记录审批操作。"
}

function formatDecisionError(err: unknown): string {
  if (err instanceof ApprovalNotFoundError) {
    return "未找到该审批，请检查审批 ID 是否正确。"
  }
  if (err instanceof ApprovalAlreadyDecidedError) {
    return "该审批已处理过，无需重复操作。"
  }
  if (err instanceof ApprovalExpiredError) {
    return "该审批已过期，请重新发起任务。"
  }
  if (err instanceof UnauthorizedSignerError) {
    return "你不在该审批的审批人名单中，无权处理。"
  }
  if (err instanceof ApprovalConfirmationRequiredError) {
    return `⚠️ ${L4_HINT_TEXT}`
  }
  return "⚠️ 审批处理时出现问题，请稍后重试。"
}

export async function handleApprovalDecision(
  input: HandleApprovalDecisionInput
): Promise<HandleApprovalDecisionResult> {
  try {
    const checkpoint = await prisma.approvalCheckpoint.findUnique({
      where: { checkpointId: input.checkpointId },
      select: { workspaceId: true, workflowRunId: true },
    })
    if (!checkpoint || checkpoint.workspaceId !== input.workspaceId) {
      const text = "未找到该审批，或该审批不属于当前工作空间，无法操作。"
      const reply = await sendChannelReply({
        channel: input.channel,
        credentials: input.credentials,
        receiveIdType: input.receiveIdType,
        target: input.target,
        text,
      })
      await completeInboundMessage(input.inboundId)
      return { ok: true, replySent: reply.ok, error: reply.ok ? undefined : reply.error }
    }

    const user = await prisma.user.findUnique({
      where: { id: input.userId },
      select: { email: true },
    })
    const actor = user?.email || `im-user:${input.userId}`

    const decided = await decideApprovalCheckpoint(
      input.checkpointId,
      input.decision,
      actor,
      input.reason,
      {
        runL3Gate: async (gateInput) => {
          const gate = await checkAutomationGate(gateInput)
          return gate.ok ? { ok: true } : { ok: false, response: gate.response }
        },
        writeAuditLog: async (auditInput) => {
          await writeAuditLog(auditInput)
        },
      },
      { confirmed: true }
    )

    if (input.decision === "approved" && checkpoint.workflowRunId) {
      watchTaskProgress({
        channel: input.channel,
        credentials: input.credentials,
        receiveIdType: input.receiveIdType,
        target: input.target,
        workspaceId: input.workspaceId,
        taskId: decided.taskId ?? null,
        runId: checkpoint.workflowRunId,
      })
    }

    const text = formatDecided(input.decision, decided)
    const reply = await sendChannelReply({
      channel: input.channel,
      credentials: input.credentials,
      receiveIdType: input.receiveIdType,
      target: input.target,
      text,
    })
    if (!reply.ok) {
      logger.warn("[im/approval] 审批回复出站失败", {
        inboundId: input.inboundId,
        channel: input.channel,
        checkpointId: input.checkpointId,
        error: reply.error,
      })
    }
    await completeInboundMessage(input.inboundId)
    return { ok: true, replySent: reply.ok, error: reply.ok ? undefined : reply.error }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error("[im/approval] 审批决策失败", {
      inboundId: input.inboundId,
      checkpointId: input.checkpointId,
      decision: input.decision,
      workspaceId: input.workspaceId,
      error: message,
    })
    let noticeSent = false
    const text = formatDecisionError(err)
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
