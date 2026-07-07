/**
 * POST /api/openclaw/channels/send
 *
 * 发送消息到指定渠道（包装 ChannelConfigAdapter.sendMessage）。
 * 仅作为消息发送的 HTTP 入口；具体落地由 ChannelConfigAdapter 决定
 * （CLI 桥接 vs 私有 IM API）。
 *
 * P2-1（2026-07-07）：补 RBAC 包装（MEMBER），符合 AGENTS.md §6.1 租户边界要求。
 */

import { NextResponse } from "next/server"
import { z } from "zod"
import { createGatewayClient } from "@/lib/server/adapters/openclaw/gateway-client"
import {
  createChannelConfigAdapter,
} from "@/lib/server/adapters/openclaw/channel-config"
import { withRBAC } from "@/lib/server/api-handler"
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
})

export const POST = withRBAC(async (req: Request, _ctx: WorkspaceContext): Promise<Response> => {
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
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "发送消息请求参数不合法",
          reason: parsed.error.issues[0]?.message ?? "字段校验失败",
          nextStep: "请确认 channel / target / body 字段填写正确",
        },
      },
      { status: 400 }
    )
  }

  try {
    const gateway = createGatewayClient()
    const adapter = createChannelConfigAdapter(gateway)
    const result = await adapter.sendMessage(parsed.data)

    return NextResponse.json(
      {
        ok: result.ok,
        data: {
          channel: result.channel,
          messageId: result.messageId,
          sentAt: result.sentAt,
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
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "发送消息请求处理异常",
          reason: err instanceof Error ? err.message : String(err),
          nextStep: "请稍后重试",
        },
      },
      { status: 500 }
    )
  }
}, "MEMBER")
