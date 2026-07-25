/**
 * POST /api/openclaw/channels/webhook/[channel]
 *
 * 飞书/企业微信等私有 IM 渠道的 webhook 入口。
 *
 * ## 任务约束
 *
 * - 入口路由**不写业务库**（webhook 是入站边界，先入队列）。
 * - 凭据从请求头或 HTTP 服务发现环境中获取（生产中应注入）。
 * - 仅做：验签 → 解析 → 返回归一化消息（不入业务库，不触发副作用）。
 *
 * 注意：本路由不调用 sendMessage 出站，仅消费 IM 平台的入站事件。
 *
 * ## P0-4 修复
 *
 * - 每次 webhook 请求生成 traceId，落入响应头与响应体
 * - 写入 AuditLog（webhook.received）+ ExecutionEvent（webhook.received）作为入站观测记录
 * - workspaceId 从 x-workspace-id 头解析；缺失时使用 "webhook-inbound" 占位
 *   （AuditLog/ExecutionEvent 是观测性记录，不属于业务写库，符合原"不写库"约束）
 *
 * ## 凭据注入策略
 *
 * 凭据应由调用方通过 HTTP middleware 注入到 `req.headers` 的
 * `x-channel-credentials` 自定义头中（格式 JSON），避免在 webhook 路由内
 * 直接持有 secret。本实现 mock 接收该 header 用于单元测试。
 *
 * 生产中应改用 KMS / Vault 等托管密钥系统 —— 当前阶段先约定接口形态。
 */

import { NextRequest, NextResponse } from "next/server"
import { randomUUID } from "crypto"
import { z } from "zod"
import type { MessageChannel } from "@hermesclaw/openclaw-adapter"
import { FeishuChannelAdapter, WecomChannelAdapter } from "@hermesclaw/openclaw-adapter"
import { prisma } from "@/lib/prisma"
// P0-E.5 修复：统一审计入口（替代 prisma.auditLog.create 直写）
import { writeAuditLog, createAuditEntry, updateAuditEntry } from "@/lib/server/audit"

export const dynamic = "force-dynamic"

const ChannelParamSchema = z.enum(["feishu", "wecom"])

const FeishuCredsSchema = z.object({
  appId: z.string().min(1),
  appSecret: z.string().min(1),
  verificationToken: z.string().min(1),
})

const WecomCredsSchema = z.object({
  corpId: z.string().min(1),
  corpSecret: z.string().min(1),
  agentId: z.string().min(1),
  token: z.string().optional(),
  encodingAESKey: z.string().optional(),
})

interface Params {
  channel: string
}

function buildAdapter(
  channel: "feishu" | "wecom",
  credsJson: string | null
): MessageChannel | { error: { message: string; reason: string; nextStep: string } } {
  if (!credsJson) {
    return {
      error: {
        message: "缺少渠道凭据",
        reason: "请求未携带凭据头 x-channel-credentials",
        nextStep: "请在接入此 webhook 路由前注入凭据",
      },
    }
  }

  let parsedCreds: unknown
  try {
    parsedCreds = JSON.parse(credsJson)
  } catch {
    return {
      error: {
        message: "凭据格式错误",
        reason: "无法解析 JSON",
        nextStep: "请提供合法的 JSON 凭据",
      },
    }
  }

  if (channel === "feishu") {
    const r = FeishuCredsSchema.safeParse(parsedCreds)
    if (!r.success) {
      return {
        error: {
          message: "飞书凭据不合法",
          reason: r.error.issues[0]?.message ?? "字段校验失败",
          nextStep: "请确认 appId / appSecret / verificationToken 完整",
        },
      }
    }
    return new FeishuChannelAdapter(r.data)
  } else {
    const r = WecomCredsSchema.safeParse(parsedCreds)
    if (!r.success) {
      return {
        error: {
          message: "企微凭据不合法",
          reason: r.error.issues[0]?.message ?? "字段校验失败",
          nextStep: "请确认 corpId / corpSecret / agentId 完整",
        },
      }
    }
    return new WecomChannelAdapter(r.data)
  }
}

/**
 * P0-4 修复：写入 AuditLog + ExecutionEvent 作为入站观测记录。
 *
 * 不写入业务表（保留原"webhook 不写库"约束）—— 仅观测性记录。
 * 审计失败不阻塞主流程。
 */
async function writeWebhookObservability(input: {
  traceId: string
  workspaceId: string
  channel: "feishu" | "wecom"
  phase: "received" | "verified" | "parsed" | "failed"
  status: "success" | "failed"
  detail: string
  errorCode?: string
  payloadContext?: Record<string, unknown>
}): Promise<void> {
  const eventTs = new Date()
  try {
    // P0-E.5 修复：按 status 分支 — success → writeAuditLog；failed → createAuditEntry+updateAuditEntry
    const auditRiskLevel = input.phase === "failed" ? "high" : "low"
    const auditContext = {
      traceId: input.traceId,
      channel: input.channel,
      phase: input.phase,
      errorCode: input.errorCode ?? null,
      ...input.payloadContext,
    }
    if (input.status === "success") {
      await writeAuditLog({
        workspaceId: input.workspaceId,
        actor: "system:webhook",
        action: `webhook.${input.phase}`,
        targetType: "WebhookInbound",
        targetId: `${input.channel}:${input.traceId}`,
        detail: input.detail,
        riskLevel: auditRiskLevel,
        triggeredBy: "system",
        traceId: input.traceId,
        contextSnapshot: auditContext,
      })
    } else {
      const _entry = await createAuditEntry({
        workspaceId: input.workspaceId,
        actor: "system:webhook",
        action: `webhook.${input.phase}`,
        targetType: "WebhookInbound",
        targetId: `${input.channel}:${input.traceId}`,
        detail: input.detail,
        riskLevel: auditRiskLevel,
        triggeredBy: "system",
        traceId: input.traceId,
        contextSnapshot: auditContext,
      })
      await updateAuditEntry({
        auditId: _entry.auditId,
        status: "failed",
      })
    }
  } catch {
    // 审计失败不阻塞
  }

  try {
    await prisma.executionEvent.create({
      data: {
        eventId: `evt-${randomUUID()}`,
        taskId: `webhook-${input.traceId}`,
        workflowRunId: `webhook-${input.traceId}`,
        runtimeId: "webhook-inbound",
        eventType: "webhook.received",
        status: input.status === "success" ? "completed" : "failed",
        timestamp: eventTs,
        payload: {
          traceId: input.traceId,
          channel: input.channel,
          phase: input.phase,
          detail: input.detail,
          errorCode: input.errorCode ?? null,
          ...input.payloadContext,
        },
        workspaceId: input.workspaceId,
        connectorId: `webhook:${input.channel}`,
      },
    })
  } catch {
    // 事件写入失败不阻塞
  }
}

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<Params> }
): Promise<Response> {
  // P0-4 修复：每个 webhook 请求生成唯一 traceId
  const traceId = `trace-webhook-${randomUUID()}`
  // workspaceId 从 header 解析；缺失时使用占位符（观测性记录需要非空 workspaceId）
  const workspaceId = req.headers.get("x-workspace-id") || "webhook-inbound"

  const { channel } = await ctx.params

  const paramCheck = ChannelParamSchema.safeParse(channel)
  if (!paramCheck.success) {
    await writeWebhookObservability({
      traceId,
      workspaceId,
      channel: "feishu", // 默认占位
      phase: "failed",
      status: "failed",
      detail: `webhook 暂不支持此渠道: ${channel}`,
      errorCode: "UNSUPPORTED_CHANNEL",
      payloadContext: { rawChannel: channel },
    })
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "webhook 暂不支持此渠道",
          reason: `渠道「${channel}」无入站适配器`,
          nextStep: "目前仅支持 feishu / wecom",
        },
        traceId,
      },
      { status: 404 }
    )
  }

  const channelTyped = paramCheck.data

  // 读取凭据（生产应来自 KMS / Vault / Secrets 注入）
  const credsHeader = req.headers.get("x-channel-credentials")

  const adapterOrError = buildAdapter(channelTyped, credsHeader)
  if ("error" in adapterOrError) {
    await writeWebhookObservability({
      traceId,
      workspaceId,
      channel: channelTyped,
      phase: "failed",
      status: "failed",
      detail: `凭据构建失败: ${adapterOrError.error.message}`,
      errorCode: "CREDENTIAL_INVALID",
      payloadContext: { reason: adapterOrError.error.reason },
    })
    return NextResponse.json(
      { ok: false, error: adapterOrError.error, traceId },
      { status: 500 }
    )
  }
  const adapter = adapterOrError

  // 读取 body 字符串（验签需要原始字符串，避免 JSON.parse 后丢失空白）
  let rawBody: string
  try {
    rawBody = await req.text()
  } catch {
    await writeWebhookObservability({
      traceId,
      workspaceId,
      channel: channelTyped,
      phase: "failed",
      status: "failed",
      detail: "读取请求体失败",
      errorCode: "BODY_READ_FAILED",
    })
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "读取请求体失败",
          reason: "无法读取 webhook body",
          nextStep: "请检查请求是否完整",
        },
        traceId,
      },
      { status: 400 }
    )
  }

  // 转换为 Record 提供给 adapter.verifyWebhook（headers 是小写键）
  const headers: Record<string, string> = {}
  req.headers.forEach((v, k) => {
    headers[k.toLowerCase()] = v
  })

  if (!adapter.verifyWebhook(headers, rawBody)) {
    await writeWebhookObservability({
      traceId,
      workspaceId,
      channel: channelTyped,
      phase: "failed",
      status: "failed",
      detail: "webhook 验签未通过",
      errorCode: "VERIFY_FAILED",
    })
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "webhook 验签未通过",
          reason: "凭据签名或格式不正确",
          nextStep: "请检查凭据是否与 IM 平台后台一致",
        },
        traceId,
      },
      { status: 401 }
    )
  }

  // 解析 body
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(rawBody)
  } catch {
    await writeWebhookObservability({
      traceId,
      workspaceId,
      channel: channelTyped,
      phase: "failed",
      status: "failed",
      detail: "webhook body 非合法 JSON",
      errorCode: "JSON_PARSE_FAILED",
    })
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "webhook body 非合法 JSON",
          reason: "无法解析",
          nextStep: "请检查 IM 平台推送格式",
        },
        traceId,
      },
      { status: 400 }
    )
  }

  try {
    const message = adapter.parseIncomingMessage(parsedJson)

    // P0-4 修复：写入观测记录（webhook 已成功验证 + 解析）
    await writeWebhookObservability({
      traceId,
      workspaceId,
      channel: channelTyped,
      phase: "parsed",
      status: "success",
      detail: `webhook 消息解析成功: ${channelTyped}`,
      payloadContext: {
        messageId: message.messageId ?? null,
        senderId: message.senderId ?? null,
        channelType: message.channelType ?? null,
        chatId: message.chatId ?? null,
      },
    })

    // 任务约束：webhook 不写业务库。仅返回归一化消息，调用方/M11 入站队列
    // 在收到此响应后会入队（实际入队由上游业务完成）。
    return NextResponse.json({
      ok: true,
      data: {
        message,
        acceptedAt: new Date().toISOString(),
        traceId,
        // ⚠ 此处仅返回解析结果；持久化由后续 /api/inbox/enqueue 完成。
      },
    })
  } catch (err) {
    await writeWebhookObservability({
      traceId,
      workspaceId,
      channel: channelTyped,
      phase: "failed",
      status: "failed",
      detail: `解析 webhook 消息失败: ${err instanceof Error ? err.message : String(err)}`,
      errorCode: "PARSE_FAILED",
    })
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "解析 webhook 消息失败",
          reason: err instanceof Error ? err.message : String(err),
          nextStep: "请检查消息体格式",
        },
        traceId,
      },
      { status: 400 }
    )
  }
}
