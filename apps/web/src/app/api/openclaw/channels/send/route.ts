/**
 * POST /api/openclaw/channels/send
 *
 * 发送消息到指定渠道（包装 ChannelConfigAdapter.sendMessage）。
 * 仅作为消息发送的 HTTP 入口；具体落地由 ChannelConfigAdapter 决定
 * （CLI 桥接 vs 私有 IM API）。
 *
 * P2-1（2026-07-07）：补 RBAC 包装（MEMBER），符合 AGENTS.md §6.1 租户边界要求。
 * P0-1（2026-07-12）：治理盲区全覆盖——添加审计日志（预记录+更新）、审批门禁、
 *   ExecutionEvent、ActionReceipt、workflowRunId/taskId 必填。
 */

import { NextResponse } from "next/server"
import { z } from "zod"
import { randomUUID } from "crypto"
import { createGatewayClient } from "@/lib/server/adapters/openclaw/gateway-client"
import {
  createChannelConfigAdapter,
} from "@/lib/server/adapters/openclaw/channel-config"
import { withRBAC } from "@/lib/server/api-handler"
import { checkAutomationGate } from "@/lib/server/guardrail"
import { createAuditEntry, updateAuditEntry, actorFromSession } from "@/lib/server/audit"
// P0-6 修复：使用 storeReceipt 替代直接 prisma.actionReceipt.create，确保 receiptHash 生成
import { storeReceipt } from "@/lib/server/receipt-store"
import { prisma } from "@/lib/prisma"
import type { WorkspaceContext } from "@/lib/workspace"

export const dynamic = "force-dynamic"

const ChannelTypeSchema = z.enum([
  "telegram", "whatsapp", "discord", "slack", "signal",
  "imessage", "googlechat", "irc", "msteams", "matrix",
  "line", "zalo", "sms", "email", "webhook",
  "feishu", "wecom",
])

const SendMessageBodySchema = z.object({
  channel: ChannelTypeSchema,
  target: z.string().min(1),
  body: z.string().min(1),
  subject: z.string().optional(),
  idempotencyKey: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  // P0-1 修复：治理必填字段
  taskId: z.string().min(1, "缺少必填字段 taskId"),
  workflowRunId: z.string().min(1, "缺少必填字段 workflowRunId"),
  traceId: z.string().optional(),
  confirm: z.boolean().optional(),
})

export const POST = withRBAC(async (req: Request, ctx: WorkspaceContext): Promise<Response> => {
  let raw: unknown
  try {
    raw = await req.json()
  } catch {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "请求体格式错误",
          reason: "无法解析 JSON",
          nextStep: "请检查请求 Content-Type 是否为 application/json",
        },
      },
      { status: 400 }
    )
  }

  const parsed = SendMessageBodySchema.safeParse(raw)
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "发送消息请求参数不合法",
          reason: firstIssue?.message ?? "字段校验失败",
          nextStep: firstIssue?.path.join(".").includes("taskId") || firstIssue?.path.join(".").includes("workflowRunId")
            ? "请通过 TaskEnvelope → WorkflowRun 链路传入真实的 taskId 和 workflowRunId"
            : "请确认 channel / target / body 字段填写正确",
        },
      },
      { status: 400 }
    )
  }

  const d = parsed.data
  const workspaceId = ctx.workspaceId
  const actor = await actorFromSession()
  const traceId = d.traceId || `trace_${randomUUID()}`
  const startMs = Date.now()

  // P0-1 修复：审批门禁 — 所有渠道发送必须过自动化门禁
  const gate = await checkAutomationGate({
    automationLevel: "L2",
    riskLevel: "medium",
    confirmed: d.confirm === true,
    actionName: `渠道消息发送: ${d.channel} → ${d.target}`,
  })
  if (!gate.ok) return gate.response

  // P0-1 修复：预执行审计 — 在 IO 发送前写入（AGENTS.md §3.5 预执行审计约定）
  const auditResult = await createAuditEntry({
    actor,
    action: "connector.execute",
    targetType: "channel",
    targetId: d.channel,
    detail: `发送消息到渠道 ${d.channel}，目标: ${d.target}，消息长度: ${d.body.length} 字符`,
    riskLevel: "medium",
    workspaceId,
    workflowRunId: d.workflowRunId,
    traceId,
    contextSnapshot: {
      channel: d.channel,
      target: d.target,
      bodyLength: d.body.length,
      taskId: d.taskId,
      workflowRunId: d.workflowRunId,
      subject: d.subject ?? null,
      idempotencyKey: d.idempotencyKey ?? null,
    },
  })

  const eventId = `evt-${randomUUID()}`
  const receiptId = `rcpt-${randomUUID()}`

  try {
    const gateway = createGatewayClient()
    const adapter = createChannelConfigAdapter(gateway)
    const result = await adapter.sendMessage({
      channel: d.channel,
      target: d.target,
      body: d.body,
      subject: d.subject,
      idempotencyKey: d.idempotencyKey,
      metadata: d.metadata,
    })

    const durationMs = Date.now() - startMs

    // P0-1 修复：更新审计状态为 success
    if (auditResult.ok) {
      updateAuditEntry({
        auditId: auditResult.auditId,
        status: "success",
        detail: `渠道消息发送成功: ${d.channel} → ${d.target}, messageId=${result.messageId ?? "N/A"}`,
        contextSnapshot: { messageId: result.messageId, durationMs, sentAt: result.sentAt },
        workspaceId,
      }).catch((err) => console.error("[channels/send] 审计更新失败:", err))
    }

    // P0-1 修复：写入 ExecutionEvent（AGENTS.md §3.2 OpenClaw 作为 Execution Truth Source）
    prisma.executionEvent.create({
      data: {
        eventId,
        taskId: d.taskId,
        workflowRunId: d.workflowRunId,
        runtimeId: "openclaw-gateway",
        eventType: "run.completed",
        status: result.ok ? "completed" : "failed",
        timestamp: new Date(),
        payload: {
          channel: d.channel,
          target: d.target,
          messageId: result.messageId ?? null,
          durationMs,
          ok: result.ok,
          bodyLength: d.body.length,
        },
        version: "1.0",
        workspaceId,
        connectorId: d.channel,
      },
    }).catch((err) => console.error("[channels/send] ExecutionEvent 写入失败:", err))

    // P0-6 修复：写入 ActionReceipt 经 storeReceipt，自动生成 receiptHash（确保 verifyReceiptHash 可核验）
    storeReceipt({
      receiptId,
      taskId: d.taskId,
      workflowRunId: d.workflowRunId,
      connectorId: d.channel,
      idempotencyKey: d.idempotencyKey || `idem-${receiptId}`,
      outcome: result.ok ? "success" : "failure",
      executedAt: new Date().toISOString(),
      response: {
        messageId: result.messageId ?? null,
        channel: result.channel,
        sentAt: result.sentAt,
      },
      errorCode: result.ok ? undefined : "CHANNEL_SEND_FAILED",
      failureReason: result.ok ? undefined : (result.error ?? "渠道发送失败"),
      retryable: !result.ok,
      durationMs,
      compensationStrategy: "manual/none",
      version: "1.0.0",
      workspaceId,
      traceId,
    }).catch((err) => console.error("[channels/send] ActionReceipt 写入失败:", err))

    return NextResponse.json(
      {
        ok: result.ok,
        data: {
          channel: result.channel,
          messageId: result.messageId,
          sentAt: result.sentAt,
          // P0-1 修复：返回治理证据
          taskId: d.taskId,
          workflowRunId: d.workflowRunId,
          traceId,
          eventId,
          receiptId,
        },
        error: result.ok
          ? undefined
          : {
              message: `发送消息到「${result.channel}」失败`,
              reason: result.error ?? "未知原因",
              nextStep: "请检查渠道是否已配置或稍后重试",
            },
      },
      { status: result.ok ? 200 : 502 }
    )
  } catch (err) {
    const durationMs = Date.now() - startMs
    const errorMessage = err instanceof Error ? err.message : String(err)

    // P0-1 修复：更新审计状态为 failed
    if (auditResult.ok) {
      updateAuditEntry({
        auditId: auditResult.auditId,
        status: "failed",
        detail: `渠道消息发送异常: ${errorMessage}`,
        contextSnapshot: { error: errorMessage, durationMs },
        workspaceId,
      }).catch((e) => console.error("[channels/send] 审计失败更新失败:", e))
    }

    // P0-1 修复：失败时亦写入 ExecutionEvent + ActionReceipt
    prisma.executionEvent.create({
      data: {
        eventId,
        taskId: d.taskId,
        workflowRunId: d.workflowRunId,
        runtimeId: "openclaw-gateway",
        eventType: "run.failed",
        status: "failed",
        timestamp: new Date(),
        payload: {
          channel: d.channel,
          target: d.target,
          durationMs,
          error: errorMessage,
          bodyLength: d.body.length,
        },
        version: "1.0",
        workspaceId,
        connectorId: d.channel,
      },
    }).catch((e) => console.error("[channels/send] ExecutionEvent(失败) 写入失败:", e))

    // P0-6 修复：失败路径同样经 storeReceipt 生成 receiptHash
    storeReceipt({
      receiptId,
      taskId: d.taskId,
      workflowRunId: d.workflowRunId,
      connectorId: d.channel,
      idempotencyKey: d.idempotencyKey || `idem-${receiptId}`,
      outcome: "failure",
      executedAt: new Date().toISOString(),
      response: { error: errorMessage },
      errorCode: "CHANNEL_SEND_EXCEPTION",
      failureReason: errorMessage,
      retryable: true,
      durationMs,
      compensationStrategy: "manual/none",
      version: "1.0.0",
      workspaceId,
      traceId,
    }).catch((e) => console.error("[channels/send] ActionReceipt(失败) 写入失败:", e))

    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "发送消息请求处理异常",
          reason: errorMessage,
          nextStep: "请稍后重试",
        },
        // P0-1 修复：失败时仍返回治理证据
        data: {
          taskId: d.taskId,
          workflowRunId: d.workflowRunId,
          traceId,
          eventId,
          receiptId,
        },
      },
      { status: 500 }
    )
  }
}, "MEMBER")