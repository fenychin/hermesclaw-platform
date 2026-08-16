/**
 * Growth Pack 数据监控服务（CC-13 前半）——social.analytics.fetch + PerformanceSnapshot
 *
 * 硬约束（ORRIX CC-13）：
 *   - 发布后 24h/72h/7d 拉取播放/完播/互动/涨粉/转化，Receipt 化
 *   - 归因维度入库（钩子类型/分镜结构/声音/封面/发布时间/平台）
 *
 * 域：apps/web 集成层。真实 social.analytics.fetch 由 OpenClaw 执行（DI），开发环境 SIMULATED。
 */
import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { AuditAction } from "@hermesclaw/event-contracts"
import type { DistributionPlatform } from "@hermesclaw/industry-pack-sdk"

export interface AnalyticsMetrics {
  views: number
  completionRate: number
  engagement: number
  followers: number
  conversions: number
}

export type AnalyticsFetcher = (
  workspaceId: string,
  platform: DistributionPlatform,
  interval: string,
) => Promise<AnalyticsMetrics>

export async function fetchAnalytics(
  workspaceId: string,
  actor: string,
  input: {
    workflowRunId: string
    platform: DistributionPlatform
    interval: "24h" | "72h" | "7d"
    attribution?: Record<string, unknown>
  },
  fetcher?: AnalyticsFetcher,
) {
  const fetcherFn: AnalyticsFetcher = fetcher ?? (async () => ({
    views: 1000,
    completionRate: 0.45,
    engagement: 150,
    followers: 20,
    conversions: 5,
  }))

  const metrics = await fetcherFn(workspaceId, input.platform, input.interval)

  const snapshot = await prisma.performanceSnapshot.create({
    data: {
      id: `ps-${crypto.randomUUID()}`,
      workspaceId,
      workflowRunId: input.workflowRunId,
      platform: input.platform,
      snapshotAt: new Date(),
      interval: input.interval,
      views: metrics.views,
      completionRate: metrics.completionRate,
      engagement: metrics.engagement,
      followers: metrics.followers,
      conversions: metrics.conversions,
    },
  })

  // 归因维度 + Receipt 化
  await prisma.actionReceipt.create({
    data: {
      receiptId: `receipt-${crypto.randomUUID()}`,
      taskId: input.workflowRunId,
      workflowRunId: input.workflowRunId,
      connectorId: `social.analytics.fetch.${input.platform}`,
      idempotencyKey: `idem-${input.workflowRunId}-${input.platform}-${input.interval}`,
      outcome: "success",
      executedAt: new Date().toISOString(),
      response: { simulated: true, platform: input.platform, interval: input.interval, ...metrics },
      version: "1.0.0",
      workspaceId,
    },
  })

  await writeAuditLog({
    actor,
    action: AuditAction.GROWTH_PROSPECT_SCORE,
    targetType: "performance-snapshot",
    targetId: snapshot.id,
    detail: `拉取平台数据（${input.platform}/${input.interval}，完播率 ${metrics.completionRate}）`,
    riskLevel: "low",
    workspaceId,
    workflowRunId: input.workflowRunId,
    contextSnapshot: { ...metrics, attribution: input.attribution ?? {} },
  })

  return { snapshot, receipt: { simulated: true, ...metrics } }
}
