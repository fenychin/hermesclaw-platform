/**
 * GET /api/cron/prune-render-cache — 定期清理过期的深度研究 HTML 渲染缓存
 *
 * 待办 B（2026-08-31）：ResearchRenderCache 表的 TTL 物理清理。
 *
 * 设计：惰性过期（render-html 读取时 expiresAt <= now 视为 miss）+ 本 cron 定期清扫双层保障。
 * 本端点删除 expiresAt < now 的过期行，防止表无限增长。
 *
 * 三域归属：Hermes Control Kernel（缓存治理，属控制面数据维护）
 *
 * 鉴权：Bearer CRON_SECRET（与 expire-leases 等一致）
 * 命名：maintenance.prune-render-cache.completed | failed
 * 频率：每天 03:30 UTC（由 Vercel Cron / docker crontab 调度）
 *
 * 模板来源：/api/cron/expire-leases（完全复用其鉴权 + 审计命名约定）
 */
import { ApiResponse } from '@/lib/server/api-response'
import { writeAuditLog } from '@/lib/server/audit'
import { SYSTEM_WORKSPACE_ID } from '@/lib/server/system-workspace'
import { logger } from '@/lib/logger'
import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { verifyCronSecret } from '@/lib/server/cron-auth'

export async function GET(req: Request) {
  try {
    const authError = verifyCronSecret(req)
    if (authError) return authError

    const { searchParams } = new URL(req.url)
    const workspaceId = searchParams.get('workspaceId') ?? undefined

    const now = new Date()
    // 可选 workspaceId 过滤；未指定则全局清理
    const where = workspaceId
      ? { workspaceId, expiresAt: { lt: now } }
      : { expiresAt: { lt: now } }

    const deleted = await prisma.researchRenderCache.deleteMany({ where })

    void writeAuditLog({
      actor: 'system',
      action: 'maintenance.prune-render-cache.completed',
      targetType: 'cron',
      targetId: 'prune-render-cache',
      detail: `Expired research render cache sweep completed. Deleted: ${deleted.count}` +
        (workspaceId ? ` (workspace=${workspaceId})` : ' (all workspaces)'),
      riskLevel: 'low',
      workspaceId: workspaceId ?? SYSTEM_WORKSPACE_ID,
      contextSnapshot: {
        deleted: deleted.count,
        scope: workspaceId ? 'single-workspace' : 'all-workspaces',
        cutoffExpiresAt: now.toISOString(),
      },
    })

    return ApiResponse.ok({ deleted: deleted.count, timestamp: now.toISOString() })
  } catch (err) {
    const message = err instanceof Error ? err.message : undefined
    logger.error('CRON prune-render-cache: failed', { error: message })

    void writeAuditLog({
      actor: 'system',
      action: 'maintenance.prune-render-cache.failed',
      targetType: 'cron',
      targetId: 'prune-render-cache',
      detail: `Expired research render cache sweep failed: ${message}`,
      riskLevel: 'medium',
      workspaceId: SYSTEM_WORKSPACE_ID,
    })

    return NextResponse.json({
      success: false,
      error: { code: 'CRON_PRUNE_RENDER_CACHE_FAILED', message: message || 'Cron execution failed' }
    }, { status: 200 })
  }
}