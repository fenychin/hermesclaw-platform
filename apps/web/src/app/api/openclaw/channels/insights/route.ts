/**
 * GET /api/openclaw/channels/insights — 渠道会话洞察（Q4）
 *
 * 聚合三路数据面，按 workspace 输出渠道会话洞察：
 *   1. Gateway status（channelSummary + sessions.count/recent）—— 在线渠道与活跃会话
 *   2. OpenClawDeliverySession —— workspace 维度渠道投递会话持久画像（活跃/渠道分布）
 *   3. ExecutionEvent（近 7 天 connectorId 事件）—— 各渠道执行量与成功率（含海外 IM）
 *
 * 海外渠道优先展示：telegram/whatsapp/discord/slack 等排序靠前。
 * Gateway 不可达时 gateway 段降级为 { reachable: false }，其余两段照常返回。
 */

import { NextResponse } from "next/server"
import { createGatewayClient } from "@/lib/server/adapters/openclaw/gateway-client"
import { withRBAC } from "@/lib/server/api-handler"
import { prisma } from "@/lib/prisma"
import type { WorkspaceContext } from "@/lib/workspace"

export const dynamic = "force-dynamic"

/** 海外/优先渠道：洞察列表排序时置顶（与 gateway-client GatewayHealth 渠道族一致） */
const OVERSEAS_CHANNELS = [
  "telegram", "whatsapp", "discord", "slack", "signal",
  "imessage", "googlechat", "irc", "msteams", "matrix",
  "line", "zalo", "sms",
] as const

const DOMESTIC_CHANNELS = ["feishu", "wecom", "email", "webhook"] as const

function channelRank(channel: string): number {
  const i = (OVERSEAS_CHANNELS as readonly string[]).indexOf(channel)
  if (i >= 0) return i
  const j = (DOMESTIC_CHANNELS as readonly string[]).indexOf(channel)
  return j >= 0 ? OVERSEAS_CHANNELS.length + j : OVERSEAS_CHANNELS.length + DOMESTIC_CHANNELS.length
}

export const GET = withRBAC(async (_req: Request, ctx: WorkspaceContext): Promise<Response> => {
  const workspaceId = ctx.workspaceId
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)

  // ── 1. Gateway 在线状态（失败降级，不阻塞其余两段） ──
  let reachable = true
  let gatewayChannels: Array<{ channel: string; status: string }> = []
  let gatewaySessions = { count: 0, recent: [] as Array<Record<string, unknown>> }
  try {
    const gateway = createGatewayClient()
    const status = await gateway.status()
    reachable = true
    gatewayChannels = (status.channelSummary ?? []).map((c) => ({
      channel: c.channel,
      status: c.status,
    }))
    gatewaySessions = {
      count: status.sessions?.count ?? 0,
      recent: (status.sessions?.recent ?? []) as Array<Record<string, unknown>>,
    }
  } catch {
    reachable = false
  }

  // ── 2. workspace 投递会话画像 ──
  const [totalDeliverySessions, activeSessions, byChannelRaw] = await Promise.all([
    prisma.openClawDeliverySession.count({ where: { workspaceId } }),
    prisma.openClawDeliverySession.count({
      where: { workspaceId, status: { in: ["opening", "active"] } },
    }),
    prisma.openClawDeliverySession.groupBy({
      by: ["channelType"],
      where: { workspaceId },
      _count: { _all: true },
      _max: { lastDeliveredAt: true },
    }),
  ])

  const byChannel = byChannelRaw
    .map((g) => ({
      channel: g.channelType,
      sessions: g._count._all,
      lastDeliveredAt: g._max.lastDeliveredAt?.toISOString() ?? null,
    }))
    .sort((a, b) => channelRank(a.channel) - channelRank(b.channel) || b.sessions - a.sessions)

  // ── 3. 近 7 天渠道执行事件（成功率 + 每日趋势） ──
  const events = await prisma.executionEvent.findMany({
    where: {
      workspaceId,
      connectorId: { not: null },
      timestamp: { gte: since },
      eventType: { in: ["run.completed", "run.failed"] },
    },
    select: { connectorId: true, status: true, timestamp: true },
  })

  const eventMap = new Map<string, { total: number; success: number; failed: number }>()
  for (const ev of events) {
    const key = ev.connectorId as string
    const agg = eventMap.get(key) ?? { total: 0, success: 0, failed: 0 }
    agg.total++
    if (ev.status === "completed") agg.success++
    else agg.failed++
    eventMap.set(key, agg)
  }
  const recent7d = [...eventMap.entries()]
    .map(([channel, agg]) => ({
      channel,
      total: agg.total,
      success: agg.success,
      failed: agg.failed,
      successRate: agg.total > 0 ? Math.round((agg.success / agg.total) * 100) : null,
    }))
    .sort((a, b) => channelRank(a.channel) - channelRank(b.channel) || b.total - a.total)

  // ── 4. 每日执行量趋势（近 7 天按日分桶，当日高亮由前端判定） ──
  const dayBuckets = new Map<string, number>()
  for (let i = 6; i >= 0; i--) {
    const d = new Date(Date.now() - i * 24 * 60 * 60 * 1000)
    dayBuckets.set(d.toISOString().slice(0, 10), 0)
  }
  for (const ev of events) {
    const key = ev.timestamp.toISOString().slice(0, 10)
    if (dayBuckets.has(key)) dayBuckets.set(key, (dayBuckets.get(key) ?? 0) + 1)
  }
  const dailyTrend = [...dayBuckets.entries()].map(([date, total]) => ({ date, total }))

  return NextResponse.json({
    ok: true,
    data: {
      generatedAt: new Date().toISOString(),
      gateway: {
        reachable,
        channels: gatewayChannels,
        sessions: gatewaySessions,
      },
      delivery: {
        totalSessions: totalDeliverySessions,
        activeSessions,
        byChannel,
      },
      recent7d,
      dailyTrend,
    },
  })
}, "VIEWER")
