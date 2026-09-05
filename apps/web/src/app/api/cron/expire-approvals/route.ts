import { ApiResponse } from '@/lib/server/api-response'
import { writeAuditLog } from '@/lib/server/audit'
import { SYSTEM_WORKSPACE_ID } from '@/lib/server/system-workspace'
import { logger } from '@/lib/logger'
import { NextResponse } from 'next/server'
import { expireStaleCheckpoints } from '@/lib/server/approval'
import { verifyCronSecret } from '@/lib/server/cron-auth'

export async function GET(req: Request) {
  try {
    // C-1 修复：使用集中鉴权（生产环境强制要求 CRON_SECRET）
    const authError = verifyCronSecret(req)
    if (authError) return authError

    const result = await expireStaleCheckpoints()

    // 遵守 AGENTS.md 维护清理命名规范：maintenance.<task>.completed
    void writeAuditLog({
      actor: 'system',
      action: 'maintenance.expire-approvals.completed',
      targetType: 'cron',
      targetId: 'expire-approvals',
      detail: `Stale approvals sweep completed. Expired count: ${result.expired}`,
      riskLevel: 'low',
      workspaceId: SYSTEM_WORKSPACE_ID
    })

    return ApiResponse.ok({ expired: result.expired })
  } catch (err: any) {
    logger.error('CRON expire-approvals: failed', { error: err.message })
    
    // 遵守 AGENTS.md 维护清理命名规范：maintenance.<task>.failed
    void writeAuditLog({
      actor: 'system',
      action: 'maintenance.expire-approvals.failed',
      targetType: 'cron',
      targetId: 'expire-approvals',
      detail: `Stale approvals sweep failed: ${err.message}`,
      riskLevel: 'medium',
      workspaceId: SYSTEM_WORKSPACE_ID
    })

    return NextResponse.json({
      success: false,
      error: { code: 'CRON_EXPIRE_FAILED', message: err.message || 'Cron execution failed' }
    }, { status: 200 })
  }
}
