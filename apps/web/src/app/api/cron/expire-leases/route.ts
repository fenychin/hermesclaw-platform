/**
 * GET /api/cron/expire-leases — 自动清理过期 ConnectorLease
 *
 * §5.2 P0 修复（2026-07-13）：将 lib/server/connectors.ts:expireStaleLeases 接入调度。
 *
 * 模板来源：/api/cron/expire-approvals（完全复用其鉴权 + 审计命名约定）。
 *
 * 三域归属：OpenClaw Execution Runtime（连接器租约状态机）
 *
 * 鉴权：Bearer CRON_SECRET（与 expire-approvals 一致）
 * 命名：maintenance.expire-leases.completed | failed
 * 频率：每 5 分钟（由外部 cron / Vercel crons 调度）
 */
import { ApiResponse } from '@/lib/server/api-response'
import { writeAuditLog } from '@/lib/server/audit'
import { logger } from '@/lib/logger'
import { NextResponse } from 'next/server'
import { expireStaleLeases } from '@/lib/server/connectors'

export async function GET(req: Request) {
  try {
    const authHeader = req.headers.get('Authorization')
    const { searchParams } = new URL(req.url)
    const secret = process.env.CRON_SECRET || 'dev_secret'
    if (authHeader !== `Bearer ${secret}` && searchParams.get('secret') !== secret) {
      return ApiResponse.apiError('Unauthorized', 401, 'UNAUTHORIZED')
    }

    // 可选 workspaceId 过滤（手动调用时用于单工作空间清理）
    const workspaceId = searchParams.get('workspaceId') ?? undefined

    const result = await expireStaleLeases(workspaceId)

    // 遵守 AGENTS.md 维护清理命名规范：maintenance.<task>.completed
    void writeAuditLog({
      actor: 'system',
      action: 'maintenance.expire-leases.completed',
      targetType: 'cron',
      targetId: 'expire-leases',
      detail: `Stale connector leases sweep completed. Scanned: ${result.scanned}, expired: ${result.expired}` +
        (workspaceId ? ` (workspace=${workspaceId})` : ' (all workspaces)'),
      riskLevel: 'low',
      workspaceId: workspaceId ?? 'system',
      contextSnapshot: {
        scanned: result.scanned,
        expired: result.expired,
        scope: workspaceId ? 'single-workspace' : 'all-workspaces',
      },
    })

    return ApiResponse.ok(result)
  } catch (err: any) {
    logger.error('CRON expire-leases: failed', { error: err.message })

    // 遵守 AGENTS.md 维护清理命名规范：maintenance.<task>.failed
    void writeAuditLog({
      actor: 'system',
      action: 'maintenance.expire-leases.failed',
      targetType: 'cron',
      targetId: 'expire-leases',
      detail: `Stale connector leases sweep failed: ${err.message}`,
      riskLevel: 'medium',
      workspaceId: 'system',
    })

    return NextResponse.json({
      success: false,
      error: { code: 'CRON_EXPIRE_LEASES_FAILED', message: err.message || 'Cron execution failed' }
    }, { status: 200 })
  }
}
