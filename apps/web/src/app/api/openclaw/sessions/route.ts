/**
 * /api/openclaw/sessions
 *
 * - GET   列出当前 workspace 的投递会话（OpenClaw Delivery Sessions）
 * - POST  创建投递会话或认知会话（kind=delivery|cognitive）
 *
 * 业务语义：
 * - 「投递会话」（Delivery Session）：OpenClaw 与某个渠道（telegram/feishu/wecom 等）建立的连接会话
 * - 「认知会话」（Cognitive Session）：Hermes 智能体的多步推理会话
 *
 * 响应格式遵循 CLAUDE.md §14.2 / §14.3：
 * - 字段名采用业务语言（sessionId 而非 deliverySessionId）
 * - 错误信息含 message / reason / nextStep 三段结构
 * - expand=true 时返回详情层（含关联会话）
 *
 * P0-5 修复：POST 创建会话补 traceId + AuditLog + ExecutionEvent，
 *           确保会话创建可追溯（无 AuditLog 的写操作禁止）。
 */

import { NextRequest, NextResponse } from "next/server"
import { randomUUID } from "crypto"
import { z } from "zod"
import {
  buildWorkspaceContext,
} from "@/lib/workspace"
import {
  CreateDeliverySessionBodySchema,
  CreateCognitiveSessionBodySchema,
  listDeliverySessions,
  createDeliverySession,
  createCognitiveSession,
  ChannelMetadataValidationError,
  type CreateDeliverySessionBody,
  type CreateCognitiveSessionBody,
} from "@/lib/server/sessions/sessions-service"
import { ForbiddenError } from "@/lib/workspace"
import { prisma } from "@/lib/prisma"
import { actorFromSession, writeAuditLog } from "@/lib/server/audit"

export const dynamic = "force-dynamic"

// ============================================================
// 列表查询 schema
// ============================================================

const ListSessionsQuerySchema = z.object({
  status: z
    .enum(["opening", "active", "closing", "closed", "expired", "error"])
    .optional(),
  channelType: z.string().trim().min(1).optional(),
  expand: z
    .union([z.literal("true"), z.literal("false")])
    .optional()
    .transform((v) => v === "true"),
  limit: z
    .string()
    .regex(/^\d+$/)
    .transform((v) => parseInt(v, 10))
    .refine((n) => n > 0 && n <= 200, "limit 必须介于 1-200")
    .optional(),
})

/**
 * GET /api/openclaw/sessions?status=&channelType=&expand=&limit=
 *
 * 默认返回 summary 视图（业务字段），expand=true 时返回详情视图（含关联会话）。
 */
export async function GET(req: NextRequest): Promise<Response> {
  let ctx
  try {
    ctx = await buildWorkspaceContext(req)
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            message: "无权限访问会话列表",
            reason: err.message,
            nextStep: "请确认当前用户已加入目标工作空间",
          },
        },
        { status: 403 },
      )
    }
    throw err
  }

  // 解析查询参数
  const url = new URL(req.url)
  const parsedQuery = ListSessionsQuerySchema.safeParse({
    status: url.searchParams.get("status") ?? undefined,
    channelType: url.searchParams.get("channelType") ?? undefined,
    expand: url.searchParams.get("expand") ?? undefined,
    limit: url.searchParams.get("limit") ?? undefined,
  })

  if (!parsedQuery.success) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "查询参数不合法",
          reason: parsedQuery.error.issues[0]?.message ?? "字段校验失败",
          nextStep: "请检查 status / channelType / expand / limit 参数",
        },
      },
      { status: 400 },
    )
  }

  try {
    const result = await listDeliverySessions({
      workspaceId: ctx.workspaceId,
      status: parsedQuery.data.status,
      channelType: parsedQuery.data.channelType,
      expand: parsedQuery.data.expand,
      limit: parsedQuery.data.limit,
    })

    return NextResponse.json({
      ok: true,
      data: {
        sessions: result.sessions,
        total: result.total,
        expand: result.expand,
        /** 业务语言提示 */
        hint:
          result.sessions.length === 0
            ? "当前工作空间尚无投递会话，POST 创建第一条"
            : undefined,
      },
    })
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "列出会话失败",
          reason: err instanceof Error ? err.message : String(err),
          nextStep: "请稍后重试，或检查 OpenClaw Gateway 是否在线",
        },
      },
      { status: 500 },
    )
  }
}

/**
 * P0-5 修复：写入 AuditLog + ExecutionEvent 记录会话创建
 *
 * 写入失败不阻塞主流程（审计非致命原则）。
 */
async function writeSessionCreatedObservability(input: {
  traceId: string
  workspaceId: string
  sessionKind: "delivery" | "cognitive"
  sessionId: string
  actor: string
  detail: string
  payloadContext?: Record<string, unknown>
}): Promise<void> {
  const eventTs = new Date()
  try {
    // P0-E.3 修复：success 路径 → writeAuditLog
    await writeAuditLog({
      workspaceId: input.workspaceId,
      actor: input.actor,
      action: `session.${input.sessionKind}.created`,
      targetType: "OpenClawSession",
      targetId: input.sessionId,
      detail: input.detail,
      riskLevel: "low",
      triggeredBy: "system",
      traceId: input.traceId,
      contextSnapshot: {
        traceId: input.traceId,
        sessionKind: input.sessionKind,
        ...input.payloadContext,
      },
    })
  } catch {
    // 审计失败不阻塞
  }

  try {
    await prisma.executionEvent.create({
      data: {
        eventId: `evt-${randomUUID()}`,
        taskId: `session-${input.sessionId}`,
        workflowRunId: `session-${input.sessionId}`,
        runtimeId: "openclaw-session",
        eventType: "session.created",
        status: "completed",
        timestamp: eventTs,
        payload: {
          traceId: input.traceId,
          sessionKind: input.sessionKind,
          sessionId: input.sessionId,
          detail: input.detail,
          ...input.payloadContext,
        },
        workspaceId: input.workspaceId,
        connectorId: `session:${input.sessionKind}`,
      },
    })
  } catch {
    // 事件写入失败不阻塞
  }
}

/**
 * POST /api/openclaw/sessions
 *
 * 创建投递会话（默认）或认知会话（kind=cognitive）。
 */
export async function POST(req: NextRequest): Promise<Response> {
  let ctx
  try {
    ctx = await buildWorkspaceContext(req)
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            message: "无权限创建会话",
            reason: err.message,
            nextStep: "请确认当前用户已加入目标工作空间",
          },
        },
        { status: 403 },
      )
    }
    throw err
  }

  // P0-5 修复：生成 traceId 用于会话创建全链路追踪
  const traceId = `trace-session-${randomUUID()}`
  const actor = await actorFromSession()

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
        traceId,
      },
      { status: 400 },
    )
  }

  // 检测 kind：默认 delivery
  const rawKind = (raw as { kind?: string } | null)?.kind ?? "delivery"

  if (rawKind === "cognitive") {
    const parsed = CreateCognitiveSessionBodySchema.safeParse(raw)
    if (!parsed.success) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            message: "创建认知会话请求参数不合法",
            reason: parsed.error.issues[0]?.message ?? "字段校验失败",
            nextStep: "请检查 cognitiveSessionId / workspaceId / agentId 等必填字段",
          },
          traceId,
        },
        { status: 400 },
      )
    }
    if (parsed.data.workspaceId !== ctx.workspaceId) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            message: "workspaceId 不匹配当前工作空间",
            reason: `请求 workspaceId=${parsed.data.workspaceId}，当前=${ctx.workspaceId}`,
            nextStep: "请使用 x-workspace-id 头或调整请求体",
          },
          traceId,
        },
        { status: 403 },
      )
    }

    try {
      const created = await createCognitiveSession(parsed.data)

      // P0-5 修复：写 AuditLog + ExecutionEvent
      await writeSessionCreatedObservability({
        traceId,
        workspaceId: ctx.workspaceId,
        sessionKind: "cognitive",
        sessionId: (created as { cognitiveSessionId?: string; sessionId?: string }).cognitiveSessionId
          ?? (created as { sessionId?: string }).sessionId
          ?? "unknown",
        actor,
        detail: `创建认知会话（agentId=${parsed.data.agentId ?? "unknown"}）`,
        payloadContext: {
          agentId: parsed.data.agentId ?? null,
          cognitiveSessionId: parsed.data.cognitiveSessionId,
        },
      })

      return NextResponse.json({ ok: true, data: created, traceId }, { status: 201 })
    } catch (err) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            message: "创建认知会话失败",
            reason: err instanceof Error ? err.message : String(err),
            nextStep: "请稍后重试",
          },
          traceId,
        },
        { status: 500 },
      )
    }
  }

  // 默认：投递会话
  const parsed = CreateDeliverySessionBodySchema.safeParse(raw)
  if (!parsed.success) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "创建投递会话请求参数不合法",
          reason: parsed.error.issues[0]?.message ?? "字段校验失败",
          nextStep:
            "请确认 deliverySessionId / workspaceId / channelType / channelId 字段填写正确",
        },
        traceId,
      },
      { status: 400 },
    )
  }

  // workspaceId 校验：必须与当前上下文一致
  const body = parsed.data as CreateDeliverySessionBody
  if (body.workspaceId !== ctx.workspaceId) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "workspaceId 不匹配当前工作空间",
          reason: `请求 workspaceId=${body.workspaceId}，当前=${ctx.workspaceId}`,
          nextStep: "请使用 x-workspace-id 头或调整请求体",
        },
        traceId,
      },
      { status: 403 },
    )
  }

  try {
    const created = await createDeliverySession(body, false)

    // P0-5 修复：写 AuditLog + ExecutionEvent
    await writeSessionCreatedObservability({
      traceId,
      workspaceId: ctx.workspaceId,
      sessionKind: "delivery",
      sessionId: (created as { deliverySessionId?: string; sessionId?: string }).deliverySessionId
        ?? (created as { sessionId?: string }).sessionId
        ?? "unknown",
      actor,
      detail: `创建投递会话（channelType=${body.channelType}, channelId=${body.channelId ?? "unknown"}）`,
      payloadContext: {
        channelType: body.channelType,
        channelId: body.channelId ?? null,
        deliverySessionId: body.deliverySessionId,
      },
    })

    return NextResponse.json({ ok: true, data: created, traceId }, { status: 201 })
  } catch (err) {
    if (err instanceof ChannelMetadataValidationError) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            message: "channelMetadata 校验失败",
            reason: err.message,
            nextStep:
              "请确认 channelMetadata 内 channelType 字段与顶层 channelType 一致",
          },
          traceId,
        },
        { status: 400 },
      )
    }
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "创建投递会话失败",
          reason: err instanceof Error ? err.message : String(err),
          nextStep: "请稍后重试",
        },
        traceId,
      },
      { status: 500 },
    )
  }
}

// 重新导出 kind=cognitive 类型供消费方理解
export type { CreateDeliverySessionBody, CreateCognitiveSessionBody }
