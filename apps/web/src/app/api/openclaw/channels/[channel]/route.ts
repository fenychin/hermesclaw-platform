/**
 * /api/openclaw/channels/[channel]
 *
 * - GET    查询单渠道健康状态
 * - DELETE 删除一个渠道
 */

import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { createGatewayClient } from "@/lib/server/adapters/openclaw/gateway-client"
import { createChannelConfigAdapter, type ChannelType } from "@/lib/server/adapters/openclaw/channel-config"

export const dynamic = "force-dynamic"

const ChannelParamSchema = z.enum([
  "telegram", "whatsapp", "discord", "slack", "signal",
  "imessage", "googlechat", "irc", "msteams", "matrix",
  "line", "zalo", "sms", "email", "webhook",
  "feishu", "wecom",
])

interface Params {
  channel: string
}

function parseChannel(channel: string):
  | { ok: true; value: ChannelType }
  | { ok: false; error: { message: string; reason: string; nextStep: string } } {
  const parsed = ChannelParamSchema.safeParse(channel)
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        message: "不支持的渠道类型",
        reason: `渠道「${channel}」不在支持列表中`,
        nextStep: "请使用 telegram/feishu/wecom 等已知渠道名",
      },
    }
  }
  return { ok: true, value: parsed.data as ChannelType }
}

export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<Params> }
): Promise<Response> {
  const { channel } = await ctx.params
  const check = parseChannel(channel)
  if (!check.ok) {
    return NextResponse.json({ ok: false, error: check.error }, { status: 400 })
  }

  try {
    const gateway = createGatewayClient()
    const adapter = createChannelConfigAdapter(gateway)
    const status = await adapter.getChannelHealth(check.value)

    return NextResponse.json({
      ok: true,
      data: { channel: status.channel, health: status.health, error: status.error },
    })
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: `查询「${channel}」健康状态失败`,
          reason: err instanceof Error ? err.message : String(err),
          nextStep: "请稍后重试",
        },
      },
      { status: 500 }
    )
  }
}

export async function DELETE(
  _req: NextRequest,
  ctx: { params: Promise<Params> }
): Promise<Response> {
  const { channel } = await ctx.params
  const check = parseChannel(channel)
  if (!check.ok) {
    return NextResponse.json({ ok: false, error: check.error }, { status: 400 })
  }

  try {
    const gateway = createGatewayClient()
    const adapter = createChannelConfigAdapter(gateway)
    const result = await adapter.removeChannel(check.value)

    if (!result.ok) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            message: `删除「${channel}」渠道失败`,
            reason: result.error ?? "未知原因",
            nextStep: "请稍后重试或检查 Gateway 日志",
          },
        },
        { status: 400 }
      )
    }

    return NextResponse.json({
      ok: true,
      data: { channel: channel, removedAt: new Date().toISOString() },
    })
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "删除渠道失败",
          reason: err instanceof Error ? err.message : String(err),
          nextStep: "请稍后重试",
        },
      },
      { status: 500 }
    )
  }
}
