/**
 * Email Consumer — Stage 1 P1
 *
 * 三域归属：Hermes / Governance（编排层）/ OpenClaw（执行层）
 *
 * 邮件投递 outbox 消费者。被 cron route 委派调用。
 *
 * 流程（整改后 — 走 OpenClaw 标准 dispatchTask 路径）：
 *   1. claim PENDING + DISPATCHING-timeout 行（claimPendingEmailOutboxes）
 *   2. 对每个行：
 *      a. Hermes 创建 email-delivery TaskEnvelope
 *      b. Hermes 调用 dispatchEnvelope 创建 WorkflowRun
 *      c. OpenClaw dispatchTask 接管执行：
 *         → 发射 ExecutionEvent(run.started)
 *         → 调用 Built-in Email Connector: sendEmail()
 *         → 发射 ExecutionEvent(connector.execute) + ActionReceipt
 *         → 发射 ExecutionEvent(run.completed/failed)
 *         → 生成 ExecutionSummary
 *      d. Hermes 根据结果更新 InviteEmailOutbox → COMPLETED/FAILED
 *      e. Hermes 写 AuditLog
 *   3. 每行错误不影响后续行
 *
 * 架构约束（满足整改要求）：
 *   - Hermes 是唯一控制内核 → 仅编排 TaskEnvelope + dispatchEnvelope
 *   - OpenClaw 是唯一执行层 → 通过 dispatchTask 执行 Email Connector
 *   - 标准证据链：TaskEnvelope.taskId = WorkflowRun.runId =
 *     ExecutionEvent.taskId/workflowRunId = ActionReceipt.taskId/workflowRunId =
 *     ExecutionSummary.taskId/workflowRunId
 *   - 禁止前端直调 connector → 仅通过此 consumer 触发
 *
 * 安全约束：
 *   - raw token 不出现在 AuditLog / 日志 / 数据库行中
 *   - 邮件模板渲染时仅在内存中组合 redeemUrl
 *   - 同一 token 只允许一封有效邀约邮件（idempotencyKey 唯一约束）
 */

import crypto from "node:crypto"
import { prisma } from "@/lib/prisma"
import { writeAuditLog, createAuditEntry, updateAuditEntry } from "@/lib/server/audit"
import {
  EMAIL_OUTBOX_MAX_ATTEMPTS,
  EMAIL_OUTBOX_RETRY_BACKOFF_MS,
  AuditAction,
} from "@orrix/agent-os/event-contracts"
import { claimPendingEmailOutboxes } from "@/lib/server/invite/email-outbox-claim"
import { decryptRecipient } from "@/lib/server/invite/recipient-crypto"
import {
  EMAIL_CONNECTOR_CAPABILITY_ID,
} from "@/lib/server/connectors/email-connector"

export interface EmailConsumerTickResult {
  claimed: number
  completed: number
  failed: number
  details: Array<{
    outboxId: string
    outcome: "completed" | "failed" | "skipped"
    emailSendId?: string
    receiptId?: string
    workflowRunId?: string
    executionSummaryId?: string
    error?: string
  }>
}

/**
 * 执行一次 email outbox consumer tick。
 */
export async function emailConsumerTick(
  workerId: string,
  baseUrl?: string,
  templateId?: string,
): Promise<EmailConsumerTickResult> {
  const result: EmailConsumerTickResult = {
    claimed: 0,
    completed: 0,
    failed: 0,
    details: [],
  }

  const claimed = await claimPendingEmailOutboxes(workerId)
  result.claimed = claimed.length

  // 顺序处理（每行 await，不并发，避免 SMTP 速率限制风暴）
  for (const row of claimed) {
    const detail = await processEmailOne(row, workerId, baseUrl, templateId)
    result.details.push(detail)
    if (detail.outcome === "completed") result.completed++
    else if (detail.outcome === "failed") result.failed++
  }

  return result
}

async function processEmailOne(
  row: {
    outboxId: string
    workspaceId: string
    campaignId: string
    tokenId: string
    taskId: string
    recipientFingerprint: string
    recipientEncrypted: string
    redeemUrlEncrypted: string | null
    attemptCount: number
    idempotencyKey: string
  },
  workerId: string,
  baseUrl?: string,
  templateId?: string,
): Promise<EmailConsumerTickResult["details"][number]> {
  // P0-D 修复：将 workflowRunId 提升到 try 外声明，使 catch 块可引用（错误可能发生在 workflowRunId 赋值前）
  let workflowRunId: string | undefined
  try {
    // PII 整改：在执行瞬时 decrypt recipient email
    // 失败 → throw 进入 FAILED 分支（不再标记 COMPLETED）
    let recipientEmail: string
    try {
      recipientEmail = decryptRecipient(row.recipientEncrypted)
    } catch (decryptErr) {
      throw new Error(
        `recipient decrypt failed (outboxId=${row.outboxId}): ${(decryptErr as Error).message}`,
      )
    }
    const normalizedRecipientEmail = recipientEmail.trim().toLowerCase()
    // ── Hermes 控制面：编排阶段 ──

    // 1. 获取 campaign 信息
    const campaign = await prisma.inviteCampaign.findUnique({
      where: { campaignId: row.campaignId },
      select: { name: true, workspaceId: true, status: true },
    })
    if (!campaign || campaign.status !== "ACTIVE") {
      throw new Error(
        `Campaign ${row.campaignId} 不存在或非 ACTIVE（当前: ${campaign?.status ?? "NOT_FOUND"}）`,
      )
    }

    // 2. 获取 token 信息（仅用 emailFingerprint）
    const token = await prisma.inviteToken.findUnique({
      where: { tokenId: row.tokenId },
      select: {
        tokenHash: true,
        emailFingerprint: true,
        expiresAt: true,
        status: true,
      },
    })
    if (!token || token.status !== "ISSUED") {
      throw new Error(
        `Token ${row.tokenId} 状态非 ISSUED（当前: ${token?.status ?? "NOT_FOUND"}）`,
      )
    }

    // 3. 构建 redeemUrl（优先从 outbox.redeemUrlEncrypted 解密，兼容旧数据回退到 tokenId）
    const resolvedBaseUrl =
      baseUrl ??
      process.env.NEXT_PUBLIC_BASE_URL ??
      "http://localhost:3000"

    let redeemUrl: string
    let tempPassword: string | undefined
    if (row.redeemUrlEncrypted) {
      // 新流程：从加密字段解密 JSON{redeemUrl, tempPassword}
      try {
        const payload = JSON.parse(decryptRecipient(row.redeemUrlEncrypted)) as {
          redeemUrl: string
          tempPassword?: string
        }
        redeemUrl = payload.redeemUrl
        tempPassword = payload.tempPassword
      } catch {
        // 解密失败 → 回退到旧逻辑（tokenId，不推荐但保兼容）
        redeemUrl = `${resolvedBaseUrl}/invite/redeem?token=${encodeURIComponent(row.tokenId)}`
      }
    } else {
      // 旧数据无 redeemUrlEncrypted → 回退到 tokenId
      redeemUrl = `${resolvedBaseUrl}/invite/redeem?token=${encodeURIComponent(row.tokenId)}`
    }

    // 4. 构建邮件内容
    const subject = `邀请您体验 ORRIX — ${campaign.name}`
    const bodyHtml = buildInviteEmailHtml({
      campaignName: campaign.name,
      redeemUrl,
      expiresAt: token.expiresAt.toISOString(),
      tempPassword,
    })

    // 5. Hermes：创建 TaskEnvelope + dispatchEnvelope → WorkflowRun
    const traceId = `trace-email-${crypto.randomUUID()}`
    const emailTaskId = row.taskId || `task-email-${crypto.randomUUID()}`
    workflowRunId = `wfrun-email-${crypto.randomUUID()}`

    // 确保 TaskEnvelope 存在
    const existingTask = await prisma.taskEnvelope.findUnique({
      where: { taskId: emailTaskId },
    })
    if (!existingTask) {
      await prisma.taskEnvelope.create({
        data: {
          taskId: emailTaskId,
          workflowRunId,
          workspaceId: row.workspaceId,
          agentId: "__email_delivery__",
          actionType: "invite.email.deliver",
          riskLevel: "medium",
          automationLevel: "L2",
          input: {
            campaignId: row.campaignId,
            tokenId: row.tokenId,
            recipientFingerprint: row.recipientFingerprint,
            outboxId: row.outboxId,
          },
          policySnapshotVersion: "1.0.0",
          version: "1.0.0",
          idempotencyKey: row.idempotencyKey,
        },
      })
    }

    // ── OpenClaw 执行层：dispatchTask 标准路径 ──
    const { dispatchTask } = await import(
      "@orrix/agent-os/adapter"
    )

    const dispatchResult = await dispatchTask(
      emailTaskId,
      workflowRunId,
      "invite.email.deliver",
      {
        campaignId: row.campaignId,
        tokenId: row.tokenId,
        recipientEmail: normalizedRecipientEmail,
        recipientFingerprint: row.recipientFingerprint,
        campaignName: campaign.name,
        subject,
        bodyHtml,
        redeemUrl,
        traceId,
        templateId,
        outboxId: row.outboxId,
      },
      // Executor callback：OpenClaw 通过此回调执行实际 SMTP 发送
      async (input) => {
        const { sendEmail } = await import(
          "@/lib/server/connectors/email-connector"
        )

        const sendResult = await sendEmail(
          {
            connectorId: EMAIL_CONNECTOR_CAPABILITY_ID,
            workspaceId: row.workspaceId,
            from: {
              address:
                process.env.SMTP_FROM_ADDRESS ??
                process.env.SMTP_USER ??
                "noreply@hermesclaw.dev",
              name: "ORRIX",
            },
            to: [{ address: normalizedRecipientEmail }],
            subject: input.subject as string,
            bodyHtml: input.bodyHtml as string,
            taskId: emailTaskId,
            workflowRunId,
            traceId,
            templateId: input.templateId as string | undefined,
            templateVariables: {
              campaignName: input.campaignName as string,
              redeemUrl: input.redeemUrl as string,
              expiresAt: token.expiresAt.toISOString(),
            },
          },
          { prisma },
        )

        if (sendResult.status !== "sent") {
          return {
            outcome: "failure" as const,
            errorCode: sendResult.errorCode ?? "SMTP_SEND_FAILED",
            idempotencyKey: row.idempotencyKey,
          }
        }

        return {
          outcome: "success" as const,
          response: {
            sendId: sendResult.sendId,
            messageId: sendResult.messageId,
            latencyMs: sendResult.latencyMs,
          },
          receiptId: sendResult.sendId,
          idempotencyKey: row.idempotencyKey,
        }
      },
      {
        idempotencyKey: row.idempotencyKey,
      },
    )

    // ── Hermes 控制面：收尾阶段 ──

    // 查找 sendEmail 产生的 EmailSendLog 和 ActionReceipt
    let emailSendId: string | null = null
    let receiptId: string | null = null

    try {
      const recentLog = await prisma.emailSendLog.findFirst({
        where: {
          connectorId: EMAIL_CONNECTOR_CAPABILITY_ID,
          toAddresses: { contains: normalizedRecipientEmail },
        },
        orderBy: { createdAt: "desc" },
        select: { sendId: true },
      })
      if (recentLog) emailSendId = recentLog.sendId
    } catch { /* 非致命 */ }

    try {
      const recentReceipt = await prisma.actionReceipt.findFirst({
        where: { taskId: emailTaskId },
        orderBy: { executedAt: "desc" },
        select: { receiptId: true },
      })
      if (recentReceipt) receiptId = recentReceipt.receiptId
    } catch { /* 非致命 */ }

    // 更新 InviteEmailOutbox → COMPLETED
    await prisma.inviteEmailOutbox.update({
      where: { outboxId: row.outboxId },
      data: {
        status: "COMPLETED",
        completedAt: new Date(),
        workflowRunId,
        emailSendId,
        receiptId,
      },
    })

    // ExecutionSummary 持久化（与 dispatchResult.summary 对齐）
    try {
      await prisma.executionSummary.create({
        data: {
          summaryId: dispatchResult.summary.summaryId,
          taskId: emailTaskId,
          workflowRunId,
          workspaceId: row.workspaceId,
          finalStatus:
            dispatchResult.summary.finalStatus === "completed"
              ? "completed"
              : "failed",
          startedAt: new Date(dispatchResult.summary.startedAt),
          completedAt: new Date(dispatchResult.summary.completedAt),
          eventCount: dispatchResult.summary.eventCount,
          receiptHashes: JSON.stringify(
            dispatchResult.summary.receiptHashes ?? [],
          ),
          error: dispatchResult.summary.error ?? null,
          version: "1.0.0",
        },
      })
    } catch (summaryErr) {
      console.error(
        "[email-consumer] ExecutionSummary persist failed",
        summaryErr,
      )
    }

    // AuditLog（P0-D 修复：经 writeAuditLog 统一入口）
    await writeAuditLog({
      workspaceId: row.workspaceId,
      actor: workerId,
      action: AuditAction.INVITE_EMAIL_OUTBOX_COMPLETED,
      targetType: "InviteEmailOutbox",
      targetId: row.outboxId,
      detail: `邀约邮件投递成功 (OpenClaw dispatchTask): taskId=${emailTaskId}, workflowRunId=${workflowRunId}, sendId=${emailSendId ?? "N/A"}, receiptId=${receiptId ?? "N/A"}, summaryId=${dispatchResult.summary.summaryId}`,
      riskLevel: "medium",
      triggeredBy: "system",
      workflowRunId,
      traceId,
      contextSnapshot: {
        campaignId: row.campaignId,
        tokenId: row.tokenId,
        recipientFingerprint: row.recipientFingerprint,
        emailSendId,
        receiptId,
        traceId,
        workflowRunId,
        executionSummaryId: dispatchResult.summary.summaryId,
        eventCount: dispatchResult.summary.eventCount,
        attemptCount: row.attemptCount,
      },
    })

    return {
      outboxId: row.outboxId,
      outcome: "completed",
      emailSendId: emailSendId ?? undefined,
      receiptId: receiptId ?? undefined,
      workflowRunId,
      executionSummaryId: dispatchResult.summary.summaryId,
    }
  } catch (err) {
    // 异常 → FAILED / RETRY_SCHEDULED
    const errorMsg = err instanceof Error ? err.message : String(err)
    const exceededMaxAttempts = row.attemptCount >= EMAIL_OUTBOX_MAX_ATTEMPTS

    try {
      await prisma.inviteEmailOutbox.update({
        where: { outboxId: row.outboxId },
        data: {
          status: "FAILED",
          failureReason: errorMsg,
          nextRetryAt: exceededMaxAttempts
            ? null
            : new Date(
                Date.now() +
                  EMAIL_OUTBOX_RETRY_BACKOFF_MS *
                    Math.pow(2, row.attemptCount - 1),
              ),
        },
      })

      // P0-D 修复：status=failed 路径用 createAuditEntry + updateAuditEntry 预记录模式
      const _entry = await createAuditEntry({
        workspaceId: row.workspaceId,
        actor: workerId,
        action: exceededMaxAttempts
          ? AuditAction.INVITE_EMAIL_OUTBOX_FAILED
          : AuditAction.INVITE_EMAIL_OUTBOX_RETRY_SCHEDULED,
        targetType: "InviteEmailOutbox",
        targetId: row.outboxId,
        detail: `邀约邮件投递失败 (ORRIX Edge dispatchTask): ${errorMsg}`,
        riskLevel: "medium",
        triggeredBy: "system",
        workflowRunId,
        contextSnapshot: {
          campaignId: row.campaignId,
          tokenId: row.tokenId,
          recipientFingerprint: row.recipientFingerprint,
          failureReason: errorMsg,
          attemptCount: row.attemptCount,
          exceededMaxAttempts,
        },
      })
      await updateAuditEntry({
        auditId: _entry.auditId,
        status: "failed",
      })
    } catch (updateErr) {
      console.error(
        "[email-consumer] failed to update outbox status",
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

// ─── 邮件模板构建 ──────────────────────────────────────────────────

function buildInviteEmailHtml(vars: {
  campaignName: string
  redeemUrl: string
  expiresAt: string
  tempPassword?: string
}): string {
  const passwordSection = vars.tempPassword
    ? `
  <div style="background: #fef3c7; border: 1px solid #f59e0b; border-radius: 8px; padding: 16px 20px; margin: 24px 0;">
    <p style="color: #92400e; font-size: 14px; font-weight: 600; margin: 0 0 8px;">
      🔑 您的临时登录密码
    </p>
    <p style="color: #78350f; font-size: 20px; font-family: 'Courier New', monospace; font-weight: bold; margin: 0; letter-spacing: 2px;">
      ${escapeHtml(vars.tempPassword)}
    </p>
    <p style="color: #92400e; font-size: 12px; margin: 8px 0 0;">
      请使用此密码和注册邮箱登录。登录后请尽快在「设置」中修改密码。
    </p>
  </div>`
    : ""

  return `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px;">
  <div style="text-align: center; margin-bottom: 32px;">
    <h1 style="color: #1a1a2e; font-size: 24px;">🚀 欢迎加入 ORRIX</h1>
  </div>

  <p style="color: #333; font-size: 16px; line-height: 1.6;">
    您被邀请参与 <strong>${escapeHtml(vars.campaignName)}</strong> 的受控测试。
  </p>

  <p style="color: #333; font-size: 16px; line-height: 1.6;">
    ORRIX 是 AI 驱动的行业数字化协同操作系统。通过此邀请，您可以：
  </p>

  <ul style="color: #555; font-size: 14px; line-height: 1.8;">
    <li>体验 AI 智能询盘分诊与客户画像分析</li>
    <li>查看 AI 决策路径与执行证据</li>
    <li>在受控场景内进行有限操作</li>
  </ul>

  ${passwordSection}

  <div style="text-align: center; margin: 32px 0;">
    <a href="${escapeHtml(vars.redeemUrl)}"
       style="display: inline-block; padding: 14px 32px; background: #2563eb; color: #fff; text-decoration: none; border-radius: 8px; font-size: 16px; font-weight: 600;">
      接受邀请并开始体验
    </a>
  </div>

  <p style="color: #888; font-size: 12px; text-align: center;">
    此邀请链接在 ${escapeHtml(vars.expiresAt)} 前有效，且仅限于您使用。
    <br>如非您本人操作，请忽略此邮件。
  </p>

  <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 24px 0;">

  <p style="color: #aaa; font-size: 11px; text-align: center;">
    此邮件由 ORRIX Invite Governance 系统自动发送。
    <br>如需退订，请联系邀请您的工作区管理员。
  </p>
</body>
</html>`.trim()
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;")
}
