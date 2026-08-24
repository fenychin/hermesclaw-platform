import { withRBAC } from "@/lib/server/api-handler"
import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { AuditAction } from "@orrix/agent-os/event-contracts"

/**
 * 分发通道凭据直配（发布前 token 注入入口）：
 *   GET  —— 渠道列表 + 各渠道 token 配置状态（仅回显 masked 摘要，不回传明文）
 *   PUT  —— 写入/更新某渠道凭据（DB 只存 masked 摘要，明文走 Secret 注入位）
 *
 * 存储：复用 Connector 模型（category="growth-publish"，config 存 masked 摘要）。
 * 安全约束：token 明文不落库、不回传；DB 仅存 masked 摘要与配置时间。
 */

interface ChannelDef {
  id: "TIKTOK" | "YOUTUBE_SHORTS" | "LINKEDIN" | "X"
  name: string
  desc: string
  envKey: string
}

const CHANNELS: ChannelDef[] = [
  { id: "TIKTOK", name: "TikTok", desc: "短视频草稿箱（Direct Post API）", envKey: "TIKTOK_ACCESS_TOKEN" },
  { id: "YOUTUBE_SHORTS", name: "YouTube Shorts", desc: "Shorts 草稿上传（OAuth）", envKey: "YOUTUBE_OAUTH_ACCESS_TOKEN" },
  { id: "LINKEDIN", name: "LinkedIn", desc: "职场动态分发（待接连接器）", envKey: "LINKEDIN_ACCESS_TOKEN" },
  { id: "X", name: "X (Twitter)", desc: "推文分发（待接连接器）", envKey: "X_ACCESS_TOKEN" },
]

const CATEGORY = "growth-publish"

function maskToken(token: string): string {
  if (token.length <= 8) return "••••"
  return `${token.slice(0, 4)}••••${token.slice(-4)}`
}

async function loadChannelConnectors(workspaceId: string) {
  return prisma.connector.findMany({
    where: { workspaceId, category: CATEGORY },
    select: { name: true, config: true, updatedAt: true },
  })
}

export const GET = withRBAC(async (_req: Request, ctx: any) => {
  const rows = await loadChannelConnectors(ctx.workspaceId)
  const channels = CHANNELS.map((c) => {
    const envConfigured = !!process.env[c.envKey]
    const row = rows.find((r) => r.name === c.id)
    const cfg = (row?.config ?? {}) as { masked?: string }
    return {
      id: c.id,
      name: c.name,
      desc: c.desc,
      envKey: c.envKey,
      configured: envConfigured || !!cfg.masked,
      source: envConfigured ? "env" : cfg.masked ? "manual" : "none",
      masked: envConfigured ? maskToken(process.env[c.envKey] as string) : cfg.masked ?? null,
      updatedAt: row?.updatedAt?.toISOString() ?? null,
    }
  })
  return Response.json({ success: true, data: { channels } })
}, "VIEWER")

export const PUT = withRBAC(async (req: Request, ctx: any) => {
  const body = await req.json()
  const channel = CHANNELS.find((c) => c.id === body.platform)
  if (!channel) return Response.json({ success: false, error: "未知分发渠道" }, { status: 400 })
  const token = String(body.token ?? "").trim()
  if (!token) return Response.json({ success: false, error: "token 不能为空" }, { status: 400 })

  const masked = maskToken(token)
  const existing = await prisma.connector.findFirst({
    where: { workspaceId: ctx.workspaceId, category: CATEGORY, name: channel.id },
  })
  if (existing) {
    await prisma.connector.update({
      where: { id: existing.id },
      data: { config: { masked }, status: "available" },
    })
  } else {
    await prisma.connector.create({
      data: {
        id: `conn-${crypto.randomUUID()}`,
        workspaceId: ctx.workspaceId,
        name: channel.id,
        iconEmoji: "📡",
        description: `${channel.name} 分发通道凭据（${channel.desc}）`,
        category: CATEGORY,
        source: "custom",
        health: "healthy",
        permissions: "[]",
        usedByAgents: "[]",
        config: { masked },
      },
    })
  }

  await writeAuditLog({
    actor: ctx.userId || "system",
    action: AuditAction.GROWTH_PROSPECT_SCORE,
    targetType: "connector",
    targetId: channel.id,
    detail: `配置分发渠道凭据：${channel.id}（仅存 masked 摘要）`,
    riskLevel: "high",
    workspaceId: ctx.workspaceId,
  })

  return Response.json({ success: true, data: { platform: channel.id, masked } })
}, "MEMBER")
