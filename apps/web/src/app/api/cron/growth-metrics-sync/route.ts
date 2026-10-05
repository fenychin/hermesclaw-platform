import { NextResponse } from "next/server"
import { logger } from "@/lib/logger"
import { writeAuditLog } from "@/lib/server/audit"
import { SYSTEM_WORKSPACE_ID } from "@/lib/server/system-workspace"
import { verifyCronSecret } from "@/lib/server/cron-auth"
import { prisma } from "@/lib/prisma"
import { syncMockMetrics } from "@/lib/server/content-factory/metrics-service"

/**
 * 营销工作室 · 发布表现指标定时回流（闭环批次 D）
 *
 * 断链修复：流量监测页的平台表现（PerformanceMetric）此前仅能手工 CSV 导入，
 * 发布中心 PUBLISHED 任务的指标回流无人驱动 → 复盘中心「看板/指引」拿不到数据。
 * 本 cron 对每个存在 PUBLISHED 发布任务的工作区执行 DeterministicMock 同步
 * （syncMockMetrics 幂等 upsert：publishTaskId+metricDate+source 唯一，重复执行不重复计数），
 * 回流后复盘中心的归因链（attribution.templateId）与画廊表现分（gallery-stats）自然生效。
 *
 * 建议每天一次；真实平台 API 接入后替换 provider（syncMockMetrics → 真实 fetcher）。
 */
export async function GET(request: Request) {
  const authError = verifyCronSecret(request)
  if (authError) return authError

  const metricDate = new Date().toISOString().slice(0, 10)
  const workspaces = await prisma.publishTask.findMany({
    where: { status: "PUBLISHED" },
    select: { workspaceId: true },
    distinct: ["workspaceId"],
  })

  const results: Array<{ workspaceId: string; imported: number; overwritten: number; failed: number; skipped?: string }> = []
  let ok = 0
  let errored = 0
  for (const { workspaceId } of workspaces) {
    try {
      const result = await syncMockMetrics(workspaceId, "system", { metricDate, confirmOverwrite: false })
      results.push({ workspaceId, imported: result.imported, overwritten: result.overwritten, failed: result.failed })
      ok += 1
    } catch (error) {
      // 无 PUBLISHED 任务（404）等业务性跳过不视为 cron 失败
      const message = error instanceof Error ? error.message : String(error)
      results.push({ workspaceId, imported: 0, overwritten: 0, failed: 0, skipped: message })
      errored += 1
    }
  }

  // AGENTS.md §3.5 维护清理约定：Cron 执行结果写入 maintenance.<task>.completed 审计
  void writeAuditLog({
    actor: "system",
    action: "maintenance.growth-metrics-sync.completed",
    targetType: "cron",
    targetId: "growth-metrics-sync",
    detail: `发布表现指标回流完成：workspaces=${workspaces.length}, ok=${ok}, skipped=${errored}, date=${metricDate}`,
    riskLevel: "low",
    workspaceId: SYSTEM_WORKSPACE_ID,
    contextSnapshot: { metricDate, results },
  })

  logger.info("[cron] growth-metrics-sync 完成", { workspaces: workspaces.length, ok, errored, metricDate })
  return NextResponse.json({ success: true, metricDate, workspaces: workspaces.length, ok, errored, results })
}
