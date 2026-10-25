/**
 * 邀约用户使用轨迹聚合服务（2026-10-25）
 *
 * 三域归属：Hermes / Governance
 *
 * 需求：详情页新增「使用轨迹」板块 —— 展示受邀用户的**使用时间、调用工具、
 * token 耗费**，全部来自真实落库数据：
 *   - token 耗量：ModelUsageRecord（llm-provider 每次真实 LLM 调用一行，
 *     含输入/输出 token、积分、耗时、模型；A4 归因键自 2026-10-25 起由
 *     recordModelUsage 反查补全，历史数据按 (userId, workspaceId) 兜底归因，
 *     与 account-usage.ts 同口径）；
 *   - 工具调用：AuditLog 的执行类动作（connector.execute / model.route /
 *     task.dispatch —— 连接器执行、模型路由、任务派发的真实留痕）；
 *   - 归因范围：该 campaign 下所有 TesterWorkspaceBinding 的
 *     (userId, workspaceId) 对（每个绑定 = 一个受邀用户在其 TESTER 沙箱）。
 *
 * PII：用户标识输出 maskedEmail（P3-S1），不返回明文邮箱。
 * 可见性：仅供管理员（路由层 withRBAC ADMIN + requireGlobalAdmin +
 * resolveCampaignReadScope），页面层另有全局管理员重定向。
 */

import { prisma } from "@/lib/prisma"
import { maskEmailForDisplay } from "@/lib/server/invite/users-overview"

/** 工具调用类审计动作（真实执行留痕；治理/门禁类动作归「审计记录」Tab） */
export const TRAIL_TOOL_ACTIONS = [
  "connector.execute",
  "model.route",
  "task.dispatch",
] as const

export interface UsageTrailItem {
  id: string
  time: string
  userId: string | null
  maskedEmail: string | null
  kind: "llm" | "tool"
  /** llm: 模型名 */
  model?: string
  /** tool: 审计动作（connector.execute / model.route / task.dispatch） */
  toolAction?: string
  inputTokens?: number
  outputTokens?: number
  totalTokens?: number
  credits?: number
  latencyMs?: number | null
  /** llm: 产品端/来源描述；tool: 审计 detail */
  description?: string | null
}

export interface UsageTrailUserSummary {
  userId: string
  maskedEmail: string
  bindingStatus: string
  llmCalls: number
  toolCalls: number
  totalTokens: number
  creditsUsed: number
  lastActiveAt: string | null
}

export interface UsageTrailResult {
  windowDays: number
  bindings: Array<{
    bindingId: string
    userId: string | null
    maskedEmail: string | null
    bindingStatus: string
    workspaceId: string
    boundAt: string
  }>
  timeline: UsageTrailItem[]
  summary: {
    totalTokens: number
    llmCalls: number
    toolCalls: number
    creditsUsed: number
    lastActiveAt: string | null
    byModel: Array<{ model: string; calls: number; totalTokens: number }>
    byUser: UsageTrailUserSummary[]
  }
}

function toIso(d: Date | null): string | null {
  return d ? d.toISOString() : null
}

export async function getCampaignUsageTrail(input: {
  campaignId: string
  days: number
  limit: number
}): Promise<UsageTrailResult> {
  const { campaignId, days, limit } = input
  const since = new Date(Date.now() - days * 86_400_000)

  // 1. 归因范围：该 campaign 的全部绑定 + 用户（掩码邮箱）
  const bindings = await prisma.testerWorkspaceBinding.findMany({
    where: { campaignId },
    orderBy: { boundAt: "desc" },
    select: { bindingId: true, userId: true, workspaceId: true, status: true, boundAt: true },
  })
  const userIds = [...new Set(bindings.map((b) => b.userId).filter(Boolean))] as string[]
  const users = userIds.length
    ? await prisma.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, email: true },
      })
    : []
  const emailByUser = new Map(users.map((u) => [u.id, u.email]))
  const maskedByUser = new Map(
    users.map((u) => [u.id, maskEmailForDisplay("", u.email)]),
  )

  const bindingView = bindings.map((b) => ({
    bindingId: b.bindingId,
    userId: b.userId,
    maskedEmail: b.userId ? maskedByUser.get(b.userId) ?? null : null,
    bindingStatus: b.status,
    workspaceId: b.workspaceId,
    boundAt: b.boundAt.toISOString(),
  }))

  // 无绑定 = 无可归因范围（未重开的历史活动），返回空轨迹
  if (bindings.length === 0) {
    return {
      windowDays: days,
      bindings: [],
      timeline: [],
      summary: {
        totalTokens: 0,
        llmCalls: 0,
        toolCalls: 0,
        creditsUsed: 0,
        lastActiveAt: null,
        byModel: [],
        byUser: [],
      },
    }
  }

  // (userId, workspaceId) 归因对（与 account-usage.ts 兜底口径一致）
  const attributionPairs = bindings
    .filter((b) => b.userId)
    .map((b) => ({ userId: b.userId as string, workspaceId: b.workspaceId }))
  const wsIds = [...new Set(bindings.map((b) => b.workspaceId))]

  // 2. token 耗量（真实 LLM 调用记录）
  const [usageRows, usageAgg, usageByModel, toolRows, toolCount] = await Promise.all([
    prisma.modelUsageRecord.findMany({
      where: { OR: attributionPairs, createdAt: { gte: since } },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: {
        id: true,
        createdAt: true,
        userId: true,
        model: true,
        product: true,
        source: true,
        inputTokens: true,
        outputTokens: true,
        totalTokens: true,
        creditsUsed: true,
        latencyMs: true,
      },
    }),
    prisma.modelUsageRecord.aggregate({
      where: { OR: attributionPairs, createdAt: { gte: since } },
      _count: { _all: true },
      _sum: { totalTokens: true, creditsUsed: true },
    }),
    prisma.modelUsageRecord.groupBy({
      by: ["model"],
      where: { OR: attributionPairs, createdAt: { gte: since } },
      _count: { _all: true },
      _sum: { totalTokens: true },
      orderBy: { _sum: { totalTokens: "desc" } },
    }),
    prisma.auditLog.findMany({
      where: {
        workspaceId: { in: wsIds },
        actor: { in: userIds },
        action: { in: [...TRAIL_TOOL_ACTIONS] },
        createdAt: { gte: since },
      },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: { id: true, createdAt: true, actor: true, action: true, detail: true },
    }),
    prisma.auditLog.count({
      where: {
        workspaceId: { in: wsIds },
        actor: { in: userIds },
        action: { in: [...TRAIL_TOOL_ACTIONS] },
        createdAt: { gte: since },
      },
    }),
  ])

  // 3. 合并时间线（desc 排序后按 limit 截断）
  const llmItems: UsageTrailItem[] = usageRows.map((r) => ({
    id: r.id,
    time: r.createdAt.toISOString(),
    userId: r.userId,
    maskedEmail: r.userId ? maskedByUser.get(r.userId) ?? null : null,
    kind: "llm" as const,
    model: r.model,
    inputTokens: r.inputTokens,
    outputTokens: r.outputTokens,
    totalTokens: r.totalTokens,
    credits: Math.round(r.creditsUsed * 100) / 100,
    latencyMs: r.latencyMs,
    description: r.source ?? r.product,
  }))
  const toolItems: UsageTrailItem[] = toolRows.map((r) => ({
    id: r.id,
    time: r.createdAt.toISOString(),
    userId: r.actor,
    maskedEmail: maskedByUser.get(r.actor) ?? null,
    kind: "tool" as const,
    toolAction: r.action,
    description: r.detail,
  }))
  const timeline = [...llmItems, ...toolItems]
    .sort((a, b) => b.time.localeCompare(a.time))
    .slice(0, limit)

  // 4. 按用户汇总（LLM 聚合 + 工具计数合并）
  const usageByUserRows = userIds.length
    ? await prisma.modelUsageRecord.groupBy({
        by: ["userId"],
        where: { OR: attributionPairs, createdAt: { gte: since } },
        _count: { _all: true },
        _sum: { totalTokens: true, creditsUsed: true },
      })
    : []
  const usageByUser = new Map(
    usageByUserRows.map((g) => [
      g.userId ?? "",
      { calls: g._count._all, totalTokens: g._sum.totalTokens ?? 0, creditsUsed: g._sum.creditsUsed ?? 0 },
    ]),
  )
  const lastLlmByUser = new Map<string, string>()
  for (const r of usageRows) {
    if (r.userId && !lastLlmByUser.has(r.userId)) lastLlmByUser.set(r.userId, r.createdAt.toISOString())
  }
  const toolCountByUser = new Map<string, number>()
  const lastToolByUser = new Map<string, string>()
  for (const r of toolRows) {
    toolCountByUser.set(r.actor, (toolCountByUser.get(r.actor) ?? 0) + 1)
    if (!lastToolByUser.has(r.actor)) lastToolByUser.set(r.actor, r.createdAt.toISOString())
  }
  const lastToolAt = toolRows.length > 0 ? toolRows[0].createdAt.toISOString() : null

  const byUser: UsageTrailUserSummary[] = bindings
    .filter((b) => b.userId)
    .map((b) => {
      const userId = b.userId as string
      const u = usageByUser.get(userId) ?? { calls: 0, totalTokens: 0, creditsUsed: 0 }
      const lastLlm = lastLlmByUser.get(userId) ?? null
      const lastTool = lastToolByUser.get(userId) ?? null
      return {
        userId,
        maskedEmail: maskedByUser.get(userId) ?? "***",
        bindingStatus: b.status,
        llmCalls: u.calls,
        toolCalls: toolCountByUser.get(userId) ?? 0,
        totalTokens: u.totalTokens,
        creditsUsed: Math.round(u.creditsUsed * 100) / 100,
        lastActiveAt: [lastLlm, lastTool].filter(Boolean).sort().reverse()[0] ?? null,
      }
    })
    .sort((a, b) => (b.lastActiveAt ?? "").localeCompare(a.lastActiveAt ?? ""))

  const lastUsageAt = usageRows[0]?.createdAt.toISOString() ?? null
  const lastActiveAt = [lastUsageAt, lastToolAt].filter(Boolean).sort().reverse()[0] ?? null

  return {
    windowDays: days,
    bindings: bindingView,
    timeline,
    summary: {
      totalTokens: usageAgg._sum.totalTokens ?? 0,
      llmCalls: usageAgg._count._all,
      toolCalls: toolCount,
      creditsUsed: Math.round((usageAgg._sum.creditsUsed ?? 0) * 100) / 100,
      lastActiveAt,
      byModel: usageByModel.map((g) => ({
        model: g.model,
        calls: g._count._all,
        totalTokens: g._sum.totalTokens ?? 0,
      })),
      byUser,
    },
  }
}
