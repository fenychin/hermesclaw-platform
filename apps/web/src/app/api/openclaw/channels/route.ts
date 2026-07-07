/**
 * /api/openclaw/channels
 *
 * - GET   列出已配置的渠道（包装 ChannelConfigAdapter.listChannels）VIEWER
 * - POST  添加一个新渠道（包装 ChannelConfigAdapter.addChannel）ADMIN
 *
 * P2-1（2026-07-07）：补 RBAC 包装，符合 AGENTS.md §6.1 租户边界要求。
 *
 * 响应格式遵循 CLAUDE.md §14.2 业务语言翻译：错误信息不应暴露内部术语，
 * 用户只看到「添加渠道失败」+ 「下一步可以做什么」。
 */

import { NextResponse } from "next/server"
import { z } from "zod"
import { createGatewayClient } from "@/lib/server/adapters/openclaw/gateway-client"
import {
  createChannelConfigAdapter,
  type ChannelType,
  type ChannelConfig,
} from "@/lib/server/adapters/openclaw/channel-config"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"

export const dynamic = "force-dynamic"

// ------------------------------------------------------------
// Schemas
// ------------------------------------------------------------

const ChannelTypeSchema = z.enum([
  "telegram", "whatsapp", "discord", "slack", "signal",
  "imessage", "googlechat", "irc", "msteams", "matrix",
  "line", "zalo", "sms", "email", "webhook",
  "feishu", "wecom",
])

const AddChannelBodySchema = z.object({
  channel: ChannelTypeSchema,
  name: z.string().max(100).optional(),
  token: z.string().min(1).optional(),
  accountId: z.string().max(100).optional(),
})

// ------------------------------------------------------------
// GET /api/openclaw/channels
// ------------------------------------------------------------

export const GET = withRBAC(async (_req: Request, _ctx: WorkspaceContext): Promise<Response> => {
  try {
    const gateway = createGatewayClient()
    const adapter = createChannelConfigAdapter(gateway)
    const channels = await adapter.listChannels()

    return NextResponse.json({
      ok: true,
      data: {
        channels,
        count: channels.length,
      },
    })
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "获取渠道列表失败",
          reason: err instanceof Error ? err.message : String(err),
          nextStep: "请稍后重试，或检查 OpenClaw Gateway 是否在线",
        },
      },
      { status: 500 }
    )
  }
}, "VIEWER")

// ------------------------------------------------------------
// POST /api/openclaw/channels
// ------------------------------------------------------------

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

  const parsed = AddChannelBodySchema.safeParse(raw)
  if (!parsed.success) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "添加渠道请求参数不合法",
          reason: parsed.error.issues[0]?.message ?? "字段校验失败",
          nextStep: "请确认渠道类型与凭据字段填写正确",
        },
      },
      { status: 400 }
    )
  }

  try {
    const gateway = createGatewayClient()
    const adapter = createChannelConfigAdapter(gateway)
    const config: ChannelConfig = parsed.data as ChannelConfig
    const result = await adapter.addChannel(config)

    if (!result.ok) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            message: `添加「${parsed.data.channel}」渠道失败`,
            reason: result.error ?? "未知原因",
            nextStep: "请检查凭据是否正确，或查看 Gateway 日志",
          },
        },
        { status: 400 }
      )
    }

    return NextResponse.json({
      ok: true,
      data: {
        channel: parsed.data.channel,
        addedAt: new Date().toISOString(),
      },
    })
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "添加渠道失败",
          reason: err instanceof Error ? err.message : String(err),
          nextStep: "请稍后重试",
        },
      },
      { status: 500 }
    )
  }
}, "ADMIN")

// 仅占位：导出 ChannelType 让消费方了解支持范围（不影响运行）
export type { ChannelType }
