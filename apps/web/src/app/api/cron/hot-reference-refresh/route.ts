import { NextResponse } from 'next/server'
import { logger } from '@/lib/logger'
import { writeAuditLog } from '@/lib/server/audit'
import { SYSTEM_WORKSPACE_ID } from '@/lib/server/system-workspace'
import { verifyCronSecret } from '@/lib/server/cron-auth'
import { refreshHotReferenceMetrics } from '@/lib/server/growth/hot-reference-service'

/**
 * 爆款库热度定时刷新（阶段 2.2）：
 * trendScore 随时间衰减，需定期重算（建议每天一次）。
 * 仅刷新近 30 天窗口、单次上限 1000 条（见 hot-reference-service 常量）。
 */
export async function GET(request: Request) {
  const authError = verifyCronSecret(request)
  if (authError) return authError

  try {
    const result = await refreshHotReferenceMetrics()

    // AGENTS.md §3.5 维护清理约定：Cron 执行结果写入 maintenance.<task>.completed 审计
    void writeAuditLog({
      actor: 'system',
      action: 'maintenance.hot-reference-refresh.completed',
      targetType: 'cron',
      targetId: 'hot-reference-refresh',
      detail: `爆款库热度刷新完成：scanned=${result.scanned}, refreshed=${result.refreshed}`,
      riskLevel: 'low',
      workspaceId: SYSTEM_WORKSPACE_ID,
    })
    return NextResponse.json({ success: true, ...result })
  } catch (error: any) {
    logger.error('CRON hot-reference-refresh: execution failed', {
      service: 'cron-hot-reference-refresh',
      action: 'cron.hot-reference-refresh.failed',
      workspaceId: 'system',
      errorCode: 'CRON_HOT_REFERENCE_REFRESH_FAILED',
      errorMessage: error instanceof Error ? error.message : String(error),
    })
    const msg = error instanceof Error ? error.message : '未知错误'
    void writeAuditLog({
      actor: 'system',
      action: 'maintenance.hot-reference-refresh.failed',
      targetType: 'cron',
      targetId: 'hot-reference-refresh',
      detail: `爆款库热度刷新失败：${msg}`,
      riskLevel: 'medium',
      workspaceId: SYSTEM_WORKSPACE_ID,
    })
    return NextResponse.json(
      { success: false, error: { code: 'CRON_HOT_REFERENCE_REFRESH_FAILED', message: msg } },
      { status: 200 },
    )
  }
}
