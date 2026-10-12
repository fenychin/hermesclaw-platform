import { ApiResponse } from '@/lib/server/api-response'; import { withRBAC, type RouteContext } from '@/lib/server/api-handler'
import { checkConfirmValue } from '@/lib/server/guardrail'; import { deactivatePack, PackInstallationNotFoundError } from '@/lib/server/industry-pack-loader'
import { createAuditEntry, updateAuditEntry, actorFromSession } from '@/lib/server/audit'
import { stopHeartbeatSchedulerForPackIfIdle } from '@/lib/server/agent-runtime/heartbeat-scheduler'
import type { WorkspaceContext } from '@/lib/workspace'

export const POST = withRBAC(async (request: Request, ctx: WorkspaceContext, routeCtx: RouteContext<{ packId: string }>) => {
  const { packId } = await routeCtx.params
  let body: { confirm?: string; deactivatedBy?: string } = {}; try { body = await request.json() } catch {}
  const gate = await checkConfirmValue(body.confirm, '停用暂停行业包为高危变更，需要二次确认')
  if (!gate.ok) return gate.response

  const actor = await actorFromSession()

  // P2-3：配置与边界变更二阶段审计（AGENTS.md §3.5 v3.28）— 与 activate 对称
  const entry = await createAuditEntry({
    actor,
    action: 'industry.pack.deactivate',
    targetType: 'industry-pack',
    targetId: packId,
    detail: `停用行业包: ${packId}`,
    riskLevel: 'medium',
    workspaceId: ctx.workspaceId,
    triggeredBy: 'user',
  })

  try {
    const result = await deactivatePack(packId, ctx.workspaceId, body.deactivatedBy || actor || 'system')
    await updateAuditEntry({ auditId: entry.auditId, status: 'success', detail: `行业包 ${packId} 已停用` })
    // P0-2 修复：停用后若全库已无任何租户安装该包，停掉心跳调度器（fire-and-forget，不阻塞响应）
    void stopHeartbeatSchedulerForPackIfIdle(packId).catch(() => {})
    return ApiResponse.ok(result)
  } catch (error) {
    const msg = error instanceof Error ? error.message : '停用失败'
    await updateAuditEntry({ auditId: entry.auditId, status: 'failed', detail: `停用失败: ${msg}` })
    if (error instanceof PackInstallationNotFoundError) return ApiResponse.error(error.message, 404)
    return ApiResponse.error(msg, 500)
  }
}, 'ADMIN')
