/**
 * POST /api/openclaw/channels/webhook/[channel]
 *
 * 飞书/企业微信等私有 IM 渠道的 webhook 入口。
 *
 * ## 任务约束（P1 更新）
 *
 * - 入站边界：验签 → 解析 → 入 ImInboundMessage 队列（channel+messageId 幂等去重）
 *   → im-router 分发（/bind、/help、绑定引导、会话映射）→ 出站文本回执。
 * - 业务写库仅限 IM 队列表与会话映射；其余仍为观测性记录（AuditLog/ExecutionEvent）。
 * - 分发/回执失败不阻塞 webhook 响应（IM 平台只要求快速 200 ACK）。
 *
 * ## P1 变更
 *
 * - 飞书 url_verification 握手：原样回显 challenge（此前未回显，回调地址无法保存）
 * - 解析成功后接入 enqueueInboundMessage → routeInboundMessage → sendChannelReply
 * - 响应体追加 inboundId / deduplicated / routed / replySent 观测字段
 *
 * ## P2 变更
 *
 * - chat_routed 分支：同步回执改为快速 ACK，随后 fire-and-forget 派发
 *   dispatchChatTurnAsync（runChatTurn 真实回合 → 回复出站 → 队列终态回写）
 * - chat_routed 的入站消息不再由 webhook 置 done：状态责任移交消费器
 *
 * ## P3 变更
 *
 * - 新增 task_dispatch / approval_decision 分支：同步 ACK 后 fire-and-forget
 *   派发 handleTaskDispatch（dispatchTaskFromChat 下发 + 进度 watcher）与
 *   handleApprovalDecision（decideApprovalCheckpoint 决策 + 恢复执行推送）
 * - 两类指令的入站消息终态同样由异步服务回写；command_reply（用法提示）
 *   仍由 webhook 同步回执并置 done
 *
 * ## P0-4 修复
 *
 * - 每次 webhook 请求生成 traceId，落入响应头与响应体
 * - 写入 AuditLog（webhook.received）+ ExecutionEvent（webhook.received）作为入站观测记录
 * - workspaceId 从 x-workspace-id 头解析；缺失时使用 "webhook-inbound" 占位
 *   （AuditLog/ExecutionEvent 是观测性记录，不属于业务写库，符合原"不写库"约束）
 *
 * ## 凭据注入策略（P0 更新：DB 优先）
 *
 * 凭据优先从数据库 ImChannelAccount.encryptedCredentials 读取
 * （AES-256-GCM，经 /api/im/channels 管理端写入）。定位规则：
 * - x-workspace-id 头或 ?workspaceId= 查询参数指定工作区 → 精确匹配
 * - 未指定时若该渠道仅在一个工作区启用 → 自动定位唯一账号
 * - 多个工作区启用且未指定 → 返回 409 要求消歧
 * 未命中数据库时回退读取 `x-channel-credentials` 请求头（兼容旧接入，
 * 格式 JSON），保留用于测试与过渡期。
 */

import { NextRequest, NextResponse } from "next/server"
import { randomUUID } from "crypto"
import { z } from "zod"
import type { MessageChannel } from "@orrix/agent-os/adapter"
import {
  FeishuChannelAdapter,
  WecomChannelAdapter,
  TelegramChannelAdapter,
  DiscordChannelAdapter,
} from "@orrix/agent-os/adapter"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
// P0-E.5 修复：统一审计入口（替代 prisma.auditLog.create 直写）
import { writeAuditLog, createAuditEntry, updateAuditEntry } from "@/lib/server/audit"
// P0 更新：凭据落库读取（ImChannelAccount，AES-256-GCM）
import {
  findAccountForIngress,
  extractIngressAccountHints,
  decryptChannelCredentials,
  learnVerificationToken,
  touchChannelAccount,
  type ImChannelCredentials,
} from "@/lib/server/im/channel-accounts"
// P4-5：入站分发核心段抽取为共享 pipeline（webhook 与 WhatsApp 网关复用）
import { runInboundPipeline } from "@/lib/server/im/inbound-pipeline"
// P5 安全加固：webhook 是验签前即可达的匿名端点，挂分布式限流防 DoS/重放风暴
// （未配置 Upstash 时自动降级内存限流；限流键按渠道+IP 维度隔离）
import { rateLimitDistributed, getClientIp } from "@/lib/rate-limit"
// 2026-11-11：Slack IM Events API + 企微 AES/XML + 飞书加密事件
import { SlackChannelAdapter } from "@/lib/server/im/slack-webhook"
import {
  buildWecomAdapterPayload,
  computeWecomSignature,
  decryptWecomPayload,
  extractWecomXmlTag,
  parseWecomXmlMessage,
  safeEqualHex,
  WecomCryptoError,
} from "@/lib/server/im/wecom-crypto"
import { decryptFeishuEvent, FeishuCryptoError } from "@/lib/server/im/feishu-crypto"

export const dynamic = "force-dynamic"

const ChannelParamSchema = z.enum(["feishu", "wecom", "telegram", "discord", "slack"])

const FeishuCredsSchema = z.object({
  appId: z.string().min(1),
  appSecret: z.string().min(1),
  // 可选：未学习前为空，首次 url_verification 由 learnVerificationToken 自动捕获
  verificationToken: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.string().min(1).optional()
  ),
  // 加密模式事件验签（可选）：缺失时普通事件 fail-closed（路由层 401）
  encryptKey: z.string().optional(),
})

const WecomCredsSchema = z.object({
  corpId: z.string().min(1),
  corpSecret: z.string().min(1),
  agentId: z.string().min(1),
  // 真实企微回调是 AES 加密 XML：token / encodingAESKey 缺一不可。
  // 此处保持 optional 以兼容升级前的旧账号行——缺失时由 XML 分支返回可操作的 401
  // （提示重新保存），而不是在 buildAdapter 阶段抛 500 触发平台无限重推。
  // 新保存账号的强校验在 channel-accounts.ts:WecomCredentialsSchema。
  token: z.string().min(1).optional(),
  encodingAESKey: z.string().length(43).optional(),
})

const SlackCredsSchema = z.object({
  botToken: z.string().min(1),
  signingSecret: z.string().min(1),
  teamId: z.string().optional(),
  botUserId: z.string().optional(),
})

// P4：Telegram Bot API 凭据（botToken 由 @BotFather 签发；secretToken 用于
// setWebhook 防伪造，与 X-Telegram-Bot-Api-Secret-Token 头比对，可选）
const TelegramCredsSchema = z.object({
  botToken: z.string().min(1),
  secretToken: z.string().optional(),
})

// P4：Discord Interactions Endpoint 凭据（publicKey 为 Developer Portal 的
// Ed25519 Public Key，验签必需；applicationId 可选，防凭据跨应用串用）
const DiscordCredsSchema = z.object({
  botToken: z.string().min(1),
  publicKey: z.string().min(1),
  applicationId: z.string().optional(),
})

interface Params {
  channel: string
}

/**
 * 企微 / Slack 回调按 workspaceId + purpose 精确解析账号。
 * personal / project_cs 使用不同平台应用，回调 URL 必须带 purpose，
 * 否则同一工作区两条同渠道账号会 ambiguous。缺省回退到通用解析。
 */
async function resolvePurposeChannelAccount(
  channel: "wecom" | "slack",
  workspaceIdHint: string | null,
  purposeHint: string | null,
): Promise<Awaited<ReturnType<typeof findAccountForIngress>> | { kind: "not_found" }> {
  if (
    workspaceIdHint &&
    (purposeHint === "personal" || purposeHint === "project_cs")
  ) {
    const row = await prisma.imChannelAccount.findFirst({
      where: {
        workspaceId: workspaceIdHint,
        channel,
        purpose: purposeHint,
        enabled: true,
      },
    })
    return row ? { kind: "account", account: row } : { kind: "not_found" }
  }
  return findAccountForIngress(channel, workspaceIdHint)
}

/**
 * 已验签但不需要进入管线的平台事件（订阅通知、已读回执、Bot 自发消息等）。
 *
 * IM 平台对非 2xx 会持续重推；这类事件既不承载用户指令，也不应写队列，
 * 必须快速 200 ACK 并记录忽略原因，否则会造成重推风暴与误告警。
 */
function shouldAckIgnored(
  channel: "feishu" | "wecom" | "telegram" | "discord" | "slack",
  payload: unknown,
  credentials: ImChannelCredentials | null,
): boolean {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false
  const body = payload as Record<string, unknown>

  if (channel === "feishu") {
    const header = body.header
    if (!header || typeof header !== "object" || Array.isArray(header)) {
      // url_verification 无 header，必须放行给适配器回显 challenge
      return false
    }
    const eventType = (header as Record<string, unknown>).event_type
    return typeof eventType === "string" && eventType !== "im.message.receive_v1"
  }

  if (channel === "slack") {
    if (body.type === "url_verification") return false
    if (body.type !== "event_callback") return true
    const event = body.event
    if (!event || typeof event !== "object" || Array.isArray(event)) return true
    const e = event as Record<string, unknown>
    if (e.type !== "message" && e.type !== "app_mention") return true
    if (typeof e.subtype === "string" && e.subtype.length > 0) return true
    if (typeof e.bot_id === "string" || (e.bot_profile && typeof e.bot_profile === "object")) {
      return true
    }
    const botUserId =
      credentials && typeof credentials.botUserId === "string"
        ? credentials.botUserId
        : null
    return Boolean(botUserId && e.user === botUserId)
  }

  return false
}

function buildAdapter(
  channel: "feishu" | "wecom" | "telegram" | "discord" | "slack",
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
          nextStep: "请确认 appId / appSecret 完整（verificationToken 可留空，首次握手自动捕获）",
        },
      }
    }
    return new FeishuChannelAdapter(r.data)
  } else if (channel === "telegram") {
    // P4：Telegram 直连 Bot API webhook 模式
    const r = TelegramCredsSchema.safeParse(parsedCreds)
    if (!r.success) {
      return {
        error: {
          message: "Telegram 凭据不合法",
          reason: r.error.issues[0]?.message ?? "字段校验失败",
          nextStep: "请确认 botToken 完整（@BotFather 签发）",
        },
      }
    }
    return new TelegramChannelAdapter(r.data)
  } else if (channel === "discord") {
    // P4：Discord Interactions Endpoint 模式
    const r = DiscordCredsSchema.safeParse(parsedCreds)
    if (!r.success) {
      return {
        error: {
          message: "Discord 凭据不合法",
          reason: r.error.issues[0]?.message ?? "字段校验失败",
          nextStep: "请确认 botToken / publicKey 完整（Developer Portal 签发）",
        },
      }
    }
    return new DiscordChannelAdapter(r.data)
  } else if (channel === "slack") {
    const r = SlackCredsSchema.safeParse(parsedCreds)
    if (!r.success) {
      return {
        error: {
          message: "Slack 凭据不合法",
          reason: r.error.issues[0]?.message ?? "字段校验失败",
          nextStep: "请确认 botToken / signingSecret 完整（Slack App 后台）",
        },
      }
    }
    return new SlackChannelAdapter(r.data)
  } else {
    const r = WecomCredsSchema.safeParse(parsedCreds)
    if (!r.success) {
      return {
        error: {
          message: "企微凭据不合法",
          reason: r.error.issues[0]?.message ?? "字段校验失败",
          nextStep:
            "请确认 corpId / corpSecret / agentId / 回调 Token / EncodingAESKey 完整（企微后台「接收消息服务器配置」）",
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
  channel: "feishu" | "wecom" | "telegram" | "discord" | "slack"
  phase: "received" | "verified" | "parsed" | "failed"
  status: "success" | "failed"
  detail: string
  errorCode?: string
  payloadContext?: Record<string, unknown>
}): Promise<void> {
  const eventTs = new Date()
  // 2026-11-06：渠道归属未解析时 workspaceId 只是占位符（webhook-inbound），
  // AuditLog/ExecutionEvent 对 workspaceId 有外键约束，写入必然失败并产生
  // 「审计预记录写入失败，治理留痕已丢失」错误风暴（生产 16+ 次/分钟）。
  // 这类请求本就没有可归属的租户，改为一律写结构化日志留痕，不写库。
  if (!input.workspaceId || input.workspaceId === "webhook-inbound") {
    logger.warn("[webhook] 入站无归属工作区，跳过审计写库（仅日志留痕）", {
      traceId: input.traceId,
      channel: input.channel,
      phase: input.phase,
      errorCode: input.errorCode ?? null,
      detail: input.detail,
      ...input.payloadContext,
    })
    return
  }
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

/**
 * GET /api/openclaw/channels/webhook/wecom?workspaceId=...&purpose=...
 *
 * 企业微信「接收消息服务器」URL 校验：平台用 GET 携带 msg_signature /
 * timestamp / nonce / echostr，验签并解密 echostr 后原样返回明文，
 * 否则企微后台无法保存回调地址（表现为「回调地址校验失败」）。
 *
 * 仅 wecom 支持 GET；飞书 url_verification 走 POST。
 */
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<Params> }
): Promise<Response> {
  const { channel } = await ctx.params
  const paramCheck = ChannelParamSchema.safeParse(channel)
  if (!paramCheck.success || paramCheck.data !== "wecom") {
    return new Response("not found", { status: 404 })
  }

  const url = new URL(req.url)
  const workspaceIdHint =
    req.headers.get("x-workspace-id") || url.searchParams.get("workspaceId")
  const purposeHint = url.searchParams.get("purpose")
  const echostr = url.searchParams.get("echostr")
  const msgSignature = url.searchParams.get("msg_signature") ?? ""
  const timestamp = url.searchParams.get("timestamp") ?? ""
  const nonce = url.searchParams.get("nonce") ?? ""

  if (!echostr) {
    return new Response("missing echostr", { status: 400 })
  }

  const resolution = await resolvePurposeChannelAccount(
    "wecom",
    workspaceIdHint,
    purposeHint,
  )
  if (resolution.kind !== "account") {
    logger.warn("[webhook] 企微 URL 校验未找到启用账号", {
      workspaceId: workspaceIdHint,
      purpose: purposeHint,
      resolution: resolution.kind,
    })
    return new Response("wecom account not found", { status: 404 })
  }
  const creds = await decryptChannelCredentials(resolution.account)
  const token = typeof creds?.token === "string" ? creds.token : ""
  const encodingAESKey =
    typeof creds?.encodingAESKey === "string" ? creds.encodingAESKey : ""
  const corpId = typeof creds?.corpId === "string" ? creds.corpId : null
  if (!token || !encodingAESKey) {
    return new Response("wecom crypto not configured", { status: 401 })
  }

  const expected = computeWecomSignature({
    token,
    timestamp,
    nonce,
    encrypt: echostr,
  })
  if (!msgSignature || !safeEqualHex(expected, msgSignature)) {
    return new Response("invalid signature", { status: 401 })
  }

  try {
    const decrypted = decryptWecomPayload({ encrypted: echostr, encodingAESKey, corpId })
    return new Response(decrypted.message, {
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8" },
    })
  } catch (err) {
    logger.warn("[webhook] 企微 URL 校验解密失败", {
      workspaceId: resolution.account.workspaceId,
      error: err instanceof Error ? err.message : String(err),
    })
    return new Response("decrypt failed", { status: 400 })
  }
}

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<Params> }
): Promise<Response> {
  // P0-4 修复：每个 webhook 请求生成唯一 traceId
  const traceId = `trace-webhook-${randomUUID()}`
  // workspaceId 解析：header / 查询参数提示优先，缺失时使用占位符（观测性记录需要非空 workspaceId）
  const requestUrl = new URL(req.url)
  const workspaceIdHint =
    req.headers.get("x-workspace-id") || requestUrl.searchParams.get("workspaceId")
  let workspaceId = workspaceIdHint || "webhook-inbound"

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
          nextStep: "目前仅支持 feishu / wecom / telegram / discord",
        },
        traceId,
      },
      { status: 404 }
    )
  }

  const channelTyped = paramCheck.data

  // P5 安全加固：限流在凭据解析与验签之前 —— 匿名可达面先收敛，防伪造请求
  // 打爆 DB 凭据查询。600/min/IP 对 IM 平台共享出口 IP 的正常投递流量宽松，
  // 同时足以拦截脚本化 DoS；超限返回 429（平台会按自身退避策略重推）。
  const clientIp = getClientIp(req)
  const allowed = await rateLimitDistributed(`webhook:${channelTyped}:${clientIp}`, 600, 60_000)
  if (!allowed) {
    await writeWebhookObservability({
      traceId,
      workspaceId,
      channel: channelTyped,
      phase: "failed",
      status: "failed",
      detail: `webhook 触发限流: ${clientIp}`,
      errorCode: "RATE_LIMITED",
    })
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "请求过于频繁",
          reason: "webhook 触发频率限制",
          nextStep: "请稍后重试；若为 IM 平台重推风暴请检查入站链路健康状态",
        },
        traceId,
      },
      { status: 429 }
    )
  }

  // 凭据解析（P0：DB 优先，header 兼容回退）
  let credsJson: string | null = null
  let inboundAccountId: string | null = null
  // P1：出站回执凭据（与入站验签同源；缺失时仅跳过回执，不阻塞入站）
  let replyCredentials: ImChannelCredentials | null = null

  // 读取 body 字符串（验签需要原始字符串，避免 JSON.parse 后丢失空白）。
  // 前置到凭据解析之前：多工作区同渠道冲突时需要 payload 内的 appId/token 线索消歧。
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
  const ingressHints = extractIngressAccountHints(channelTyped, rawBody)
  const purposeHint = requestUrl.searchParams.get("purpose")

  const resolution =
    channelTyped === "wecom" || channelTyped === "slack"
      ? await resolvePurposeChannelAccount(channelTyped, workspaceIdHint, purposeHint)
      : await findAccountForIngress(channelTyped, workspaceIdHint, ingressHints)
  if (resolution.kind === "account") {
    const decrypted = await decryptChannelCredentials(resolution.account)
    if (!decrypted) {
      await writeWebhookObservability({
        traceId,
        workspaceId: resolution.account.workspaceId,
        channel: channelTyped,
        phase: "failed",
        status: "failed",
        detail: "渠道凭据解密失败",
        errorCode: "CREDENTIAL_DECRYPT_FAILED",
      })
      return NextResponse.json(
        {
          ok: false,
          error: {
            message: "渠道凭据解密失败",
            reason: "ImChannelAccount.encryptedCredentials 无法解密",
            nextStep: "请检查 SECRETS_ENCRYPTION_KEY 是否与加密时一致，或在管理端重新保存凭据",
          },
          traceId,
        },
        { status: 500 }
      )
    }
    // 学习模式：存库 Verification Token 为空且本次是飞书 url_verification 握手时，
    // 自动捕获该应用的 token 加密落库（一次捕获后固化，之后验签 fail-closed 不变）
    const credentials =
      channelTyped === "feishu" &&
      !(typeof decrypted.verificationToken === "string" && decrypted.verificationToken.trim())
        ? ((await learnVerificationToken(resolution.account, rawBody)) ?? decrypted)
        : decrypted
    credsJson = JSON.stringify(credentials)
    replyCredentials = credentials
    workspaceId = resolution.account.workspaceId
    inboundAccountId = resolution.account.id
  } else {
    if (
      resolution.kind === "ambiguous" &&
      !req.headers.get("x-channel-credentials")
    ) {
      await writeWebhookObservability({
        traceId,
        workspaceId,
        channel: channelTyped,
        phase: "failed",
        status: "failed",
        detail: `渠道在 ${resolution.enabledCount} 个工作区启用，无法唯一定位凭据`,
        errorCode: "WORKSPACE_AMBIGUOUS",
        payloadContext: {
          payloadHintsTried: Boolean(ingressHints.appId || ingressHints.verificationToken),
          senderHint: ingressHints.senderId ?? null,
          conflictingWorkspaces: resolution.workspaces ?? [],
        },
      })
      return NextResponse.json(
        {
          ok: false,
          error: {
            message: "渠道凭据归属多个工作区",
            reason: `${resolution.enabledCount} 个工作区启用了 ${channelTyped} 渠道${
              resolution.workspaces?.length ? `（${resolution.workspaces.join(" / ")}）` : ""
            }`,
            nextStep:
              "请在请求头 x-workspace-id 或查询参数 workspaceId 中指定工作区；若多个工作区重复配置了同一应用凭据，请删除多余的渠道凭据",
          },
          traceId,
        },
        { status: 409 }
      )
    }
    credsJson = req.headers.get("x-channel-credentials")
    if (credsJson) {
      try {
        const headerCreds: unknown = JSON.parse(credsJson)
        if (
          headerCreds &&
          typeof headerCreds === "object" &&
          !Array.isArray(headerCreds)
        ) {
          replyCredentials = headerCreds as ImChannelCredentials
        }
      } catch {
        // 回执凭据解析失败不影响入站主流程
      }
    }
  }

  const adapterOrError = buildAdapter(channelTyped, credsJson)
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

  // 转换为 Record 提供给 adapter.verifyWebhook（headers 是小写键）
  const headers: Record<string, string> = {}
  req.headers.forEach((v, k) => {
    headers[k.toLowerCase()] = v
  })

  // 解析 body / 验签
  let parsedJson: unknown
  let wecomXml = false
  const isWecomXml =
    channelTyped === "wecom" && /^\uFEFF?\s*<xml[\s>]/i.test(rawBody.trim())

  if (isWecomXml) {
    // 企微真实回调：AES 加密 XML，不走 JSON 适配器验签
    const creds = replyCredentials as
      | { token?: string; encodingAESKey?: string; corpId?: string }
      | null
    if (!creds?.token || !creds?.encodingAESKey) {
      await writeWebhookObservability({
        traceId,
        workspaceId,
        channel: channelTyped,
        phase: "failed",
        status: "failed",
        detail: "企微回调缺少 Token / EncodingAESKey（请到 IM 渠道重新保存）",
        errorCode: "WECOM_CRYPTO_NOT_CONFIGURED",
      })
      return NextResponse.json(
        {
          ok: false,
          error: {
            message: "企微回调未配置加密凭据",
            reason: "缺少 Token / EncodingAESKey",
            nextStep: "请在「设置 → IM 渠道 → 企业微信」重新保存回调 Token 与 EncodingAESKey",
          },
          traceId,
        },
        { status: 401 },
      )
    }
    const encrypt = extractWecomXmlTag(rawBody, "Encrypt")
    if (!encrypt) {
      return NextResponse.json(
        { ok: false, error: { message: "企微回调缺少 Encrypt" }, traceId },
        { status: 400 },
      )
    }
    const ts = headers["timestamp"] ?? headers["Timestamp"] ?? ""
    const nonce = headers["nonce"] ?? headers["Nonce"] ?? ""
    const sig = headers["msg_signature"] ?? headers["MsgSignature"] ?? ""
    const expected = computeWecomSignature({
      token: creds.token,
      timestamp: ts,
      nonce,
      encrypt,
    })
    if (!sig || !safeEqualHex(expected, sig)) {
      await writeWebhookObservability({
        traceId,
        workspaceId,
        channel: channelTyped,
        phase: "failed",
        status: "failed",
        detail: "企微回调 msg_signature 校验未通过",
        errorCode: "WECOM_SIGNATURE_INVALID",
      })
      return NextResponse.json(
        { ok: false, error: { message: "企微回调验签未通过" }, traceId },
        { status: 401 },
      )
    }
    try {
      const decrypted = decryptWecomPayload({
        encrypted: encrypt,
        encodingAESKey: creds.encodingAESKey,
        corpId: creds.corpId ?? null,
      })
      parsedJson = buildWecomAdapterPayload(parseWecomXmlMessage(decrypted.message))
      wecomXml = true
    } catch (err) {
      await writeWebhookObservability({
        traceId,
        workspaceId,
        channel: channelTyped,
        phase: "failed",
        status: "failed",
        detail: `企微回调解密失败: ${err instanceof Error ? err.message : String(err)}`,
        errorCode: "WECOM_DECRYPT_FAILED",
      })
      return NextResponse.json(
        {
          ok: false,
          error: {
            message: "企微回调解密失败",
            reason: err instanceof WecomCryptoError ? err.message : "AES 解密失败",
            nextStep: "请核对 EncodingAESKey 与 CorpID 是否与企微后台一致",
          },
          traceId,
        },
        { status: 400 },
      )
    }
  } else {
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

    // 飞书加密事件：适配器已用 Encrypt Key 验签，这里解密后复用明文解析
    if (
      channelTyped === "feishu" &&
      parsedJson &&
      typeof parsedJson === "object" &&
      typeof (parsedJson as Record<string, unknown>).encrypt === "string"
    ) {
      const encryptKey = (replyCredentials as { encryptKey?: string } | null)?.encryptKey
      if (!encryptKey) {
        return NextResponse.json(
          {
            ok: false,
            error: {
              message: "飞书事件已加密但未配置 Encrypt Key",
              nextStep: "请在「设置 → IM 渠道 → 飞书」填入 Encrypt Key，或关闭飞书事件加密模式",
            },
            traceId,
          },
          { status: 400 },
        )
      }
      try {
        parsedJson = decryptFeishuEvent(
          (parsedJson as Record<string, unknown>).encrypt as string,
          encryptKey,
        )
      } catch (err) {
        return NextResponse.json(
          {
            ok: false,
            error: {
              message: "飞书加密事件解密失败",
              reason: err instanceof FeishuCryptoError ? err.message : "AES 解密失败",
            },
            traceId,
          },
          { status: 400 },
        )
      }
    }
  }

  try {
    // 已验签但无需处理的平台事件：快速 200 ACK，避免平台重推风暴。
    // 这类事件（订阅通知 / 已读回执 / Bot 自发消息）不写审计，避免高频噪声。
    if (shouldAckIgnored(channelTyped, parsedJson, replyCredentials)) {
      logger.info("[webhook] 已忽略非用户消息事件", {
        traceId,
        channel: channelTyped,
        workspaceId,
      })
      return NextResponse.json({
        ok: true,
        data: { ignored: true, reason: "非用户消息事件，已 ACK", traceId },
      })
    }

    const message = adapter.parseIncomingMessage(parsedJson)

    // P1：飞书 url_verification 握手 —— 必须原样回显 challenge，平台才能保存回调地址。
    // P4：Discord PING（type=1 Interaction）握手 —— 响应 { type: 1 } 完成 Endpoint 验证。
    // 两者 senderId 均为空串，必须先于下方 senderId 守卫处理。
    if (message.messageType === "url_verification") {
      if (channelTyped === "discord") {
        return NextResponse.json({ type: 1 })
      }
      return NextResponse.json({ challenge: message.text ?? "" })
    }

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

    if (inboundAccountId) {
      await touchChannelAccount(inboundAccountId)
    }

    // P1：缺少标识的消息不入队（仍返回 200 ACK，避免平台重试风暴）
    const messageId = message.messageId
    const senderId = message.senderId
    if (!messageId || !senderId) {
      // 企微只认纯文本 success；非文本事件（如 enter_agent）没有 MsgId，直接 ACK
      if (wecomXml) {
        return new Response("success", {
          status: 200,
          headers: { "content-type": "text/plain; charset=utf-8" },
        })
      }
      return NextResponse.json({
        ok: true,
        data: {
          message,
          acceptedAt: new Date().toISOString(),
          traceId,
          routed: "ignored",
          reason: "消息缺少 messageId/senderId，不入队",
        },
      })
    }

    // P1：入队 → 分发 → 回执（channel+messageId 唯一约束幂等，平台重推不重复消费）
    // P4-5：核心段抽取为共享 pipeline（webhook 与 WhatsApp 网关复用），本处仅保留渠道特异的回复目标计算
    const chatId = message.chatId ?? senderId
    // 飞书优先回复到来源会话（chat_id），缺 chatId 回退 open_id；
    // 企微 touser 必须是 userid，固定回发给发送者（receiveIdType 被忽略）；
    // P4：Telegram chatId 即 chat.id、Discord chatId 即 channel_id（单聊/群聊
    // 通用消息目标），优先回复来源会话，缺 chatId（channel_post 无 from、
    // Interaction 缺 channel_id 等边缘态）回退发送者。
    const replyTarget =
      channelTyped === "feishu"
        ? message.chatId
          ? { receiveIdType: "chat_id" as const, target: message.chatId }
          : { receiveIdType: "open_id" as const, target: senderId }
        : channelTyped === "telegram" || channelTyped === "discord" || channelTyped === "slack"
          ? message.chatId
            ? { receiveIdType: "chat_id" as const, target: message.chatId }
            : { receiveIdType: "chat_id" as const, target: senderId }
          : { receiveIdType: "chat_id" as const, target: senderId }

    const pipeline = await runInboundPipeline({
      channel: channelTyped,
      messageId,
      chatId,
      senderId,
      msgType: message.messageType,
      text: message.text ?? null,
      traceId,
      accountId: inboundAccountId,
      replyCredentials,
      replyTarget,
      source: "webhook",
    })
    const routed = pipeline.routed
    const replySent = pipeline.replySent
    const inboundId = pipeline.inboundId

    // 企微要求回调响应体为纯文本 success（JSON 会被判为格式错误并触发重推）
    if (wecomXml) {
      return new Response("success", {
        status: 200,
        headers: { "content-type": "text/plain; charset=utf-8" },
      })
    }

    return NextResponse.json({
      ok: true,
      data: {
        message,
        acceptedAt: new Date().toISOString(),
        traceId,
        inboundId,
        routed,
        replySent,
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
