import { NextResponse } from "next/server"; import { evaluateCanaryHealth, type AuditInput } from "@/lib/server/canary"; import { prisma } from "@/lib/prisma"; import { logger } from "@/lib/logger"
import { DEFAULT_CANARY_THRESHOLDS } from "@orrix/agent-os/kernel"
import { writeAuditLog } from "@/lib/server/audit"
import { SYSTEM_WORKSPACE_ID } from "@/lib/server/system-workspace"
import { verifyCronSecret } from "@/lib/server/cron-auth"

export async function GET(request: Request) {
  // C-1 修复：使用集中鉴权（生产环境强制要求 CRON_SECRET）
  const authError = verifyCronSecret(request)
  if (authError) return authError
  try {
    const result = await evaluateCanaryHealth(undefined, {
      writeAuditLog: async (input: AuditInput) => { const { writeAuditLog } = await import("@/lib/server/audit"); await writeAuditLog(input) },
      triggerRollback: async (canaryId: string, reason: string) => { const { prisma: db } = await import("@/lib/prisma"); const canary = await db.harnessCanary.findUnique({ where: { canaryId } }); if (!canary) return; const { executeRollback } = await import("@/lib/server/rollback"); await executeRollback({ canaryId, workspaceId: canary.workspaceId, reason, triggerType: "auto", triggeredBy: "system" }) },
      getLatestMetrics: async (workspaceId: string, agentId: string) => {
        const metricsWindowStart = new Date(Date.now() - DEFAULT_CANARY_THRESHOLDS.observationWindowMs)
        // 性能修复（2026-09-03）：只需按 status 聚合的比例值，原先全量拉取窗口内所有
        // AgentLog 行（含大 payload 字段）后在内存计数，改用 groupBy 数据库聚合。
        const statusGroups = await prisma.agentLog.groupBy({ by: ["status"], where: { workspaceId, agentId, createdAt: { gte: metricsWindowStart } }, _count: { _all: true } })
        let total = 0
        let errors = 0
        for (const g of statusGroups) {
          const count = g._count._all
          total += count
          if (g.status === 'failed' || g.status === 'error') errors += count
        }
        if (total === 0) return { errorRate: 0, successRate: 1.0, avgLatencyMs: 0, humanCorrectionRate: 0, connectorSuccessRate: 1.0 }
        return { errorRate: errors / total, successRate: (total - errors) / total, avgLatencyMs: 0, humanCorrectionRate: 0, connectorSuccessRate: 1.0 }
      },
    })
    // AGENTS.md §3.5 维护清理约定：Cron 执行结果写入 maintenance.<task>.completed 审计
    void writeAuditLog({ actor: 'system', action: 'maintenance.canary-eval.completed', targetType: 'cron', targetId: 'canary-eval', detail: `Canary evaluation completed. Result: ${JSON.stringify(result)}`, riskLevel: 'low', workspaceId: SYSTEM_WORKSPACE_ID })
    return NextResponse.json({ success: true, data: result })
  } catch (error: unknown) {
    logger.error("[cron-canary-eval] Failed")
    const message = error instanceof Error ? (error.message || "") : ""
    void writeAuditLog({ actor: 'system', action: 'maintenance.canary-eval.failed', targetType: 'cron', targetId: 'canary-eval', detail: `Canary evaluation failed: ${message || "Unknown error"}`, riskLevel: 'medium', workspaceId: SYSTEM_WORKSPACE_ID })
    return NextResponse.json({ success: false, error: { code: "CRON_CANARY_EVAL_FAILED", message: message || "Internal error" } }, { status: 200 })
  }
}
