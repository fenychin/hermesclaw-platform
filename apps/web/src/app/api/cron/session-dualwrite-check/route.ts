/**
 * 每日 Session 双写失败计数器检查 Cron（子任务1 补充要求1）
 *
 * 观察期内每日检查 getDualWriteFailureStats() 是否为 0，
 * 而不是等 7 天后一次性做一致性校验脚本才发现问题。
 *
 * 调度：每日 09:00（由外部 cron 触发）
 * 审计：maintenance.session-dualwrite-check.completed / .failed
 *
 * @module apps/web/api/cron
 */

import { ApiResponse } from '@/lib/server/api-response'
import { writeAuditLog } from '@/lib/server/audit'
import { SYSTEM_WORKSPACE_ID } from '@/lib/server/system-workspace'
import { logger } from '@/lib/logger'
import { NextResponse } from 'next/server'
import {
  getDualWriteFailureStats,
  clearDualWriteFailures,
} from '@/lib/server/session-migration-adapter'
import { verifyCronSecret } from '@/lib/server/cron-auth'

export async function GET(req: Request) {
  try {
    // C-1 修复：使用集中鉴权（生产环境强制要求 CRON_SECRET）
    const authError = verifyCronSecret(req)
    if (authError) return authError

    // 统计最近 24h 的双写失败
    const stats = getDualWriteFailureStats()
    const workspaceIds = Object.keys(stats)
    const totalFailures = workspaceIds.reduce((sum, id) => sum + stats[id], 0)

    // 审计：maintenance.<task>.completed（遵循 AGENTS.md §3.5 v3.12 命名规范）
    void writeAuditLog({
      actor: 'system',
      action: 'maintenance.session-dualwrite-check.completed',
      targetType: 'cron',
      targetId: 'session-dualwrite-check',
      detail:
        `Session 双写失败计数器检查完成。` +
        `最近 24h 失败总数: ${totalFailures}，` +
        `涉及 workspace 数: ${workspaceIds.length}，` +
        `明细: ${JSON.stringify(stats)}`,
      riskLevel: totalFailures > 0 ? 'high' : 'low',
      workspaceId: SYSTEM_WORKSPACE_ID,
    })

    // 清空计数器（防止内存无限增长，已落审计日志可追溯）
    clearDualWriteFailures()

    logger.info('[Cron] session-dualwrite-check 完成', {
      totalFailures,
      workspaceCount: workspaceIds.length,
    })

    return ApiResponse.ok({
      totalFailures,
      workspaceCount: workspaceIds.length,
      stats,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : undefined
    logger.error('[Cron] session-dualwrite-check 失败', { error: message })

    void writeAuditLog({
      actor: 'system',
      action: 'maintenance.session-dualwrite-check.failed',
      targetType: 'cron',
      targetId: 'session-dualwrite-check',
      detail: `Session 双写失败计数器检查失败: ${message}`,
      riskLevel: 'medium',
      workspaceId: SYSTEM_WORKSPACE_ID,
    })

    return NextResponse.json(
      {
        success: false,
        error: { code: 'CRON_DUALWRITE_CHECK_FAILED', message: message || 'Cron execution failed' },
      },
      { status: 200 }
    )
  }
}
