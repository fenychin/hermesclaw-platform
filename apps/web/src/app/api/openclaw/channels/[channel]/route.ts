/**
 * /api/openclaw/channels/[channel]
 *
 * - GET    查询单渠道健康状态（ADMIN + 全局管理员）
 * - DELETE 删除一个渠道（ADMIN + 全局管理员）
 *
 * P2-1（2026-07-07）：补 RBAC 包装，符合 AGENTS.md §6.1 租户边界要求。
 *
 * 2026-08-28（渠道管理收敛）：加 requireGlobalAdmin，与模型管理对齐——
 * 渠道为 Gateway 全局态，per-workspace 检查可被个人 workspace OWNER 身份绕过。
 */

import { NextResponse } from "next/server"
import { z } from "zod"
import { createGatewayClient } from "@/lib/server/adapters/openclaw/gateway-client"
import { createChannelConfigAdapter, type ChannelType } from "@/lib/server/adapters/openclaw/channel-config"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"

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

type RouteCtx = { params: Promise<Params> }

export const GET = withRBAC<RouteCtx>(async (
  _req: Request,
  _ctx: WorkspaceContext,
  routeCtx: RouteCtx,
): Promise<Response> => {
  const { channel } = await routeCtx.params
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
}, "VIEWER")

export const DELETE = withRBAC<RouteCtx>(async (
  req: Request,
  ctx: WorkspaceContext,
  routeCtx: RouteCtx,
): Promise<Response> => {
  const { channel } = await routeCtx.params
  const check = parseChannel(channel)
  if (!check.ok) {
    return NextResponse.json({ ok: false, error: check.error }, { status: 400 })
  }

  // 从查询参数读取关联的 SecretRef ID（前端删除时回传，联动清理凭据）
  const url = new URL(req.url)
  const secretId = url.searchParams.get("secretId") ?? undefined

  try {
    const gateway = createGatewayClient()
    const adapter = createChannelConfigAdapter(gateway)
    const result = await adapter.removeChannel(check.value, {
      secretId,
      workspaceId: ctx.workspaceId,
    })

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
      data: {
        channel: channel,
        removedAt: new Date().toISOString(),
        secretRefDeleted: !!secretId,
      },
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
}, "ADMIN", { requireGlobalAdmin: true })
