import { ApiResponse } from '@/lib/server/api-response'
import { writeAuditLog } from '@/lib/server/audit'
import { SYSTEM_WORKSPACE_ID } from '@/lib/server/system-workspace'
import { logger } from '@/lib/logger'
import { NextResponse } from 'next/server'
import { reapStaleGenerationJobs } from '@/lib/server/content-factory/generation-orchestrator'
import { verifyCronSecret } from '@/lib/server/cron-auth'

/**
 * stale 收尸 cron：RUNNING 过 deadlineAt 的 GenerationJob 判死 FAILED（GENERATION_JOB_TIMEOUT）。
 * 收尸不自动重试，重新生成 = 新 Job。
 */
export async function GET(req: Request) {
  try {
    const authError = verifyCronSecret(req)
    if (authError) return authError

    const result = await reapStaleGenerationJobs()

    void writeAuditLog({
      actor: 'system',
      action: 'maintenance.generation-jobs-reap.completed',
      targetType: 'cron',
      targetId: 'generation-jobs-reap',
      detail: `Stale generation jobs sweep completed. Reaped count: ${result.reaped}`,
      riskLevel: 'low',
      workspaceId: SYSTEM_WORKSPACE_ID
    })

    return ApiResponse.ok({ reaped: result.reaped, jobIds: result.jobIds })
  } catch (err) {
    const message = err instanceof Error ? err.message : undefined
    logger.error('CRON generation-jobs-reap: failed', { error: message })

    void writeAuditLog({
      actor: 'system',
      action: 'maintenance.generation-jobs-reap.failed',
      targetType: 'cron',
      targetId: 'generation-jobs-reap',
      detail: `Stale generation jobs sweep failed: ${message}`,
      riskLevel: 'medium',
      workspaceId: SYSTEM_WORKSPACE_ID
    })

    return NextResponse.json({
      success: false,
      error: { code: 'CRON_GENERATION_REAP_FAILED', message: message || 'Cron execution failed' }
    }, { status: 200 })
  }
}
