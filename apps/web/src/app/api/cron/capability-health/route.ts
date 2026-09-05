import { NextResponse } from 'next/server'
import {
  refreshCapabilityHealth,
  listBoundCapabilities,
  resolveCapabilityBinding,
} from '@/lib/server/capability-registry'
import { logger } from '@/lib/logger'
import { writeAuditLog } from '@/lib/server/audit'
import { SYSTEM_WORKSPACE_ID } from '@/lib/server/system-workspace'
import { verifyCronSecret } from '@/lib/server/cron-auth'

export async function GET(request: Request) {
  // C-1 修复：使用集中鉴权（生产环境强制要求 CRON_SECRET）
  const authError = verifyCronSecret(request)
  if (authError) return authError

  try {
    // ─── 原有逻辑：基于 UsageLog 的健康度刷新 ───
    const stats = await refreshCapabilityHealth()

    // ─── M3 新增：基于 RuntimeBinding 的健康检查 ───
    // 遍历所有存在 RuntimeBinding 的 capability，检查其绑定 runtime 的健康状态。
    // 若 runtime 不健康（degraded / unavailable），且 capability 当前状态不是 degraded
    // 或找不到运行时可用的绑定记录，则更新 capability 状态并写入事件。
    //
    // 注意：当前 M2 的 RuntimePoolManager 是内存态实现，进程重启后数据丢失。
    // 在 cron 上下文中，RuntimePoolManager 仅在 app 内存中存在（非独立进程），
    // 因此此处 resolveCapabilityBinding 不传入 runtimePoolManager，
    // 依赖 Prisma RuntimeBinding 记录的完整性做降级判断。
    const bindingHealthStats = { checked: 0, degraded: 0, unresolved: 0 }

    try {
      // 遍历所有 workspace 的绑定记录（通过 CapabilityVersion 反向获取 workspace 列表）
      const allCapabilities = await listBoundCapabilitiesWithWorkspaces()

      for (const { capabilityKey, workspaceId, bindingId, runtimeId } of allCapabilities) {
        // 解析绑定状态（不传 runtimePoolManager，仅依赖数据库绑定记录）
        const resolution = await resolveCapabilityBinding(capabilityKey, workspaceId)

        bindingHealthStats.checked++

        // 如果 runtime 不可用或未绑定，标记 capability 为 degraded
        // 注意：capabilityEffectiveStatus === "partial" 是有意设计的已知能力缺口
        // （如 hermes.memory / hermes.skill 在 M5 阶段仅占位），不应降级告警
        if (
          resolution.capabilityEffectiveStatus === 'unavailable' ||
          resolution.capabilityEffectiveStatus === 'unbound'
        ) {
          bindingHealthStats.unresolved++

          // 检查 CapabilityVersion 当前状态
          const { prisma } = await import('@/lib/prisma')
          const capRecord = await prisma.capabilityVersion.findFirst({
            where: {
              capabilityId: capabilityKey,
              workspaceId,
              status: 'active'
            }
          })

          if (capRecord && capRecord.healthStatus !== 'degraded') {
            // 更新 capability 状态为 degraded
            await prisma.capabilityVersion.update({
              where: { id: capRecord.id },
              data: {
                healthStatus: 'degraded',
                lastHealthCheckAt: new Date(),
              }
            })

            bindingHealthStats.degraded++

            // 写入审计日志
            void writeAuditLog({
              actor: 'system',
              action: 'capability.health.degraded',
              targetType: 'capability',
              targetId: capabilityKey,
              detail: `Capability ${capabilityKey}@${capRecord.version} 的健康状态因绑定 runtime 不可用而降级 (bindingId: ${bindingId}, runtimeId: ${runtimeId ?? 'unknown'}, effectiveStatus: ${resolution.capabilityEffectiveStatus})`,
              riskLevel: 'medium',
              workspaceId,
            })
          }
        }
      }
    } catch (bindingErr) {
      // M3 绑定检查失败不应阻断整个 cron 流程
      logger.error('CRON capability-health: binding health check failed', {
        service: 'cron-capability-health',
        action: 'cron.capability-health.binding-failed',
        traceId: undefined,
        workspaceId: 'system',
        errorCode: 'CRON_BINDING_HEALTH_FAILED',
        errorMessage: bindingErr instanceof Error ? bindingErr.message : String(bindingErr),
        errorStack: bindingErr instanceof Error ? bindingErr.stack : undefined,
      })
    }

    // AGENTS.md §3.5 维护清理约定：Cron 执行结果写入 maintenance.<task>.completed 审计
    void writeAuditLog({
      actor: 'system',
      action: 'maintenance.capability-health.completed',
      targetType: 'cron',
      targetId: 'capability-health',
      detail: `Capability health refresh completed. Stats: ${JSON.stringify(stats)}. Binding health: ${JSON.stringify(bindingHealthStats)}`,
      riskLevel: 'low',
      workspaceId: SYSTEM_WORKSPACE_ID
    })

    return NextResponse.json({
      success: true,
      ...stats,
      bindingHealth: bindingHealthStats,
    })
  } catch (error: any) {
    logger.error('CRON capability-health: execution failed', {
      service: 'cron-capability-health',
      action: 'cron.capability-health.failed',
      traceId: undefined,
      workspaceId: 'system',
      errorCode: 'CRON_CAPABILITY_HEALTH_FAILED',
      errorMessage: error instanceof Error ? error.message : String(error),
      errorStack: error instanceof Error ? error.stack : undefined
    })
    void writeAuditLog({
      actor: 'system',
      action: 'maintenance.capability-health.failed',
      targetType: 'cron',
      targetId: 'capability-health',
      detail: `Capability health refresh failed: ${error instanceof Error ? error.message : String(error)}`,
      riskLevel: 'medium',
      workspaceId: SYSTEM_WORKSPACE_ID
    })
    const msg = error instanceof Error ? error.message : '未知错误'
    return NextResponse.json(
      { success: false, error: { code: 'CRON_CAPABILITY_HEALTH_FAILED', message: msg } },
      { status: 200 }
    )
  }
}

/**
 * 遍历所有 workspace 中已存在 RuntimeBinding 的 capability 列表。
 *
 * 注：由于 RuntimeBinding 表没有直接关联 workspace 的 CapabilityVersion，
 * 此函数通过 CapabilityVersion 表反向查询已绑定的 capability 列表，
 * 确保只处理实际存在的 capability。
 */
async function listBoundCapabilitiesWithWorkspaces(): Promise<
  Array<{ capabilityKey: string; workspaceId: string; bindingId: string; runtimeId: string | null }>
> {
  const { prisma } = await import('@/lib/prisma')

  // 性能修复（2026-09-03）：原先无界 findMany + 循环内逐条 findFirst（N+1），
  // 随租户×能力数量线性增长。现改为：绑定表设扫描上限 + 存在性校验合并为单条 OR 批量查询。
  const MAX_BINDINGS_SCAN = 1000
  const bindings = await prisma.runtimeBinding.findMany({ take: MAX_BINDINGS_SCAN })

  const existingCaps = bindings.length
    ? await prisma.capabilityVersion.findMany({
        where: {
          OR: bindings.map((b) => ({
            capabilityId: b.capabilityKey,
            workspaceId: b.workspaceId,
            status: { in: ['active', 'deprecated'] },
          })),
        },
        select: { capabilityId: true, workspaceId: true },
      })
    : []
  const existingKeys = new Set(existingCaps.map((c) => `${c.workspaceId}::${c.capabilityId}`))

  const results: Array<{ capabilityKey: string; workspaceId: string; bindingId: string; runtimeId: string | null }> = []

  for (const b of bindings) {
    if (!existingKeys.has(`${b.workspaceId}::${b.capabilityKey}`)) continue
    const policy = b.routingPolicy as Record<string, unknown> | null
    results.push({
      capabilityKey: b.capabilityKey,
      workspaceId: b.workspaceId,
      bindingId: b.bindingId,
      runtimeId: (policy?.runtimeId as string) ?? null,
    })
  }

  return results
}
