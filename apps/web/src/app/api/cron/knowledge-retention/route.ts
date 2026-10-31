/**
 * GET /api/cron/knowledge-retention —— 知识保留期巡检（P4 合规核查）
 *
 * verifyCronSecret 鉴权（与 capability-health 同款）；active 资产超保留期 →
 * status=deprecated（软治理，不物理删除）；DB 更新 + 同进程 store 内存同步 +
 * maintenance.knowledge-retention.completed 审计（§3.5 命名规范）。
 */
import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { verifyCronSecret } from "@/lib/server/cron-auth"
import { logger } from "@/lib/logger"
import { SYSTEM_WORKSPACE_ID } from "@/lib/server/system-workspace"
import { resolveRetentionDays, KNOWLEDGE_RETENTION_MAX_DEPRECATE_PER_RUN } from "@/lib/server/knowledge/retention"
import { getKnowledgeStore } from "@/lib/server/knowledge/route-shared"

export async function GET(request: Request) {
  const authError = verifyCronSecret(request)
  if (authError) return authError

  try {
    const now = Date.now()
    const assets = await prisma.knowledgeAsset.findMany({
      where: { status: { in: ["active", "approved", "evaluated", "indexed", "parsed"] } },
      select: { assetId: true, tenantId: true, retentionPolicyId: true, createdAt: true, status: true },
    })

    const expiredByTenant = new Map<string, string[]>()
    for (const a of assets) {
      const days = resolveRetentionDays(a.retentionPolicyId)
      const expiresAt = a.createdAt.getTime() + days * 24 * 60 * 60 * 1000
      if (expiresAt <= now) {
        const list = expiredByTenant.get(a.tenantId) ?? []
        list.push(a.assetId)
        expiredByTenant.set(a.tenantId, list)
      }
    }

    let deprecatedTotal = 0
    let truncated = false
    for (const [tenantId, assetIds] of expiredByTenant) {
      const capped = assetIds.slice(0, KNOWLEDGE_RETENTION_MAX_DEPRECATE_PER_RUN)
      if (assetIds.length > capped.length) truncated = true
      if (capped.length === 0) continue

      await prisma.knowledgeAsset.updateMany({
        where: { assetId: { in: capped } },
        data: { status: "deprecated" },
      })
      // 同进程内存同步（store 未恢复该租户时静默跳过，DB 为准）
      try {
        const store = getKnowledgeStore(tenantId)
        store.applyRetentionDeprecation(tenantId, capped)
      } catch {
        // store 同步失败不阻断（DB 是事实源）
      }
      deprecatedTotal += capped.length
    }

    await writeAuditLog({
      actor: "cron",
      action: AuditAction.MAINTENANCE_KNOWLEDGE_RETENTION_COMPLETED,
      targetType: "knowledge_asset",
      targetId: "retention-scan",
      riskLevel: "low",
      automationLevel: "L2",
      triggeredBy: "cron",
      workspaceId: SYSTEM_WORKSPACE_ID,
      detail: `保留期巡检完成：扫描 ${assets.length} 个资产，弃用 ${deprecatedTotal} 个${truncated ? "（本次截断，剩余下轮处理）" : ""}`,
      contextSnapshot: { scanned: assets.length, deprecated: deprecatedTotal, truncated },
    }).catch((err) => {
      logger.warn("[knowledge-retention] 审计写入失败", { error: err instanceof Error ? err.message : "未知" })
    })

    return NextResponse.json({ ok: true, scanned: assets.length, deprecated: deprecatedTotal, truncated })
  } catch (err) {
    logger.error("[knowledge-retention] 巡检失败", { error: err instanceof Error ? err.message : "未知" })
    await writeAuditLog({
      actor: "cron",
      action: AuditAction.MAINTENANCE_KNOWLEDGE_RETENTION_FAILED,
      targetType: "knowledge_asset",
      targetId: "retention-scan",
      riskLevel: "medium",
      automationLevel: "L2",
      triggeredBy: "cron",
      workspaceId: SYSTEM_WORKSPACE_ID,
      detail: `保留期巡检失败: ${err instanceof Error ? err.message : "未知错误"}`,
      contextSnapshot: {},
    }).catch(() => {})
    return NextResponse.json({ ok: false }, { status: 500 })
  }
}
