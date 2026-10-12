/**
 * Runtime Incident Scheduler —— M9 阶段运行时 incident 监控调度
 *
 * 周期性扫描 runtime 实例的心跳状态，调用 RuntimeIncidentMonitor 生成 Incident。
 *
 * 设计决策：
 * - 调度器独立于 Next.js API Route，避免 HTTP 边界阻塞
 * - 进程内 setInterval 调度（M6-M9 范围；后续可替换为 systemd / k8s cron）
 * - 扫描间隔默认 10s（与心跳超时 30s 配套，保证有 3 次心跳机会）
 * - 真实场景下应注入 RuntimePoolManager 的活跃实例列表；当前使用 mock 便于演示
 *
 * P1-002 修复：添加 maintenance.runtime-incident-scheduler.completed/failed 审计日志（AGENTS.md §3.5）
 *
 * @module apps/web
 */

import {
  RuntimeIncidentMonitor,
  IncidentClassification,
  type IncidentRepositoryPort,
  type AlarmDispatcherPort,
} from "@orrix/agent-os/runtime-pool"
import { writeAuditLog } from "@/lib/server/audit"
import { SYSTEM_WORKSPACE_ID } from "@/lib/server/system-workspace"
import { logger } from "@/lib/logger"

export interface IncidentSchedulerOptions {
  /** 扫描间隔（毫秒）。默认 10 秒。 */
  scanIntervalMs?: number
  /** 心跳超时阈值（毫秒）。默认 30 秒。 */
  heartbeatTimeoutMs?: number
  /** 实例心跳源（默认 mock；生产应注入 RuntimePoolManager）。 */
  heartbeatSource?: RuntimeHeartbeatSource
}

/**
 * Runtime 心跳源接口（由 apps/web 层实现）。
 * 当前用 mock 实现以便测试，后续接入 RuntimePoolManager 真实数据。
 */
export interface RuntimeHeartbeatSource {
  /** 列出所有已知 runtime 实例及其最新心跳。 */
  listRuntimeSnapshots(): Promise<
    Array<{
      runtimeId: string
      workspaceId: string
      lastHeartbeatAt: Date | null
      /** 进程是否存活（外部探测）。本阶段使用 mock = heartbeat 存在即视为存活。 */
      processAlive: boolean
      /** 已连续心跳超时次数。 */
      consecutiveTimeouts: number
    }>
  >
}

/** 默认 mock 心跳源（M9 阶段：返回空列表，无真实 runtime）。 */
class MockHeartbeatSource implements RuntimeHeartbeatSource {
  async listRuntimeSnapshots() {
    // M9 阶段：未集成 RuntimePoolManager，返回空数组
    // 真实实现应从 prisma.runtimeInstance + RuntimeHeartbeat 查询
    return []
  }
}

/**
 * 创建 Incident Scheduler 单例。
 *
 * 启动后返回 stop() 函数供调用方显式停止调度（避免热重载泄漏）。
 */
export function startIncidentScheduler(
  repo: IncidentRepositoryPort,
  alarm: AlarmDispatcherPort,
  options: IncidentSchedulerOptions = {},
): { stop: () => void } {
  const scanIntervalMs = options.scanIntervalMs ?? 10_000
  const timeoutMs = options.heartbeatTimeoutMs ?? 30_000
  const heartbeatSource = options.heartbeatSource ?? new MockHeartbeatSource()

  const monitor = new RuntimeIncidentMonitor({ repo, alarm })

  let stopped = false
  const timer: ReturnType<typeof setInterval> = setInterval(async () => {
    if (stopped) return
    try {
      const snapshots = await heartbeatSource.listRuntimeSnapshots()
      let incidentCount = 0
      for (const snap of snapshots) {
        // 仅处理心跳超时 / 进程不存活的情况
        const elapsed = snap.lastHeartbeatAt
          ? Date.now() - snap.lastHeartbeatAt.getTime()
          : Infinity
        if (elapsed < timeoutMs && snap.processAlive) {
          continue
        }

        await monitor.scanRuntime({
          runtimeId: snap.runtimeId,
          workspaceId: snap.workspaceId,
          lastHeartbeatAt: snap.lastHeartbeatAt,
          processAlive: snap.processAlive,
          consecutiveTimeouts: snap.consecutiveTimeouts,
          // 候选 provider 默认空数组，后续接入真实 catalog 时填充
          candidates: [],
        })
        incidentCount++
      }

      // P1-002 修复：写入审计日志（AGENTS.md §3.5）
      if (incidentCount > 0) {
        void writeAuditLog({
          actor: "system",
          action: "maintenance.runtime-incident-scheduler.completed",
          targetType: "system",
          targetId: "runtime-incident-scheduler",
          detail: `Incident scan completed: scanned ${snapshots.length} runtimes, generated ${incidentCount} incidents`,
          riskLevel: "low",
          workspaceId: SYSTEM_WORKSPACE_ID, // 平台级运行时巡检审计
          contextSnapshot: {
            scanned: snapshots.length,
            incidents: incidentCount,
          },
        }).catch(() => {})
      }
    } catch (err) {
      logger.error("[IncidentScheduler] 扫描异常", {
        error: err instanceof Error ? err.message : String(err),
      })

      // P1-002 修复：写入失败审计日志
      void writeAuditLog({
        actor: "system",
        action: "maintenance.runtime-incident-scheduler.failed",
        targetType: "system",
        targetId: "runtime-incident-scheduler",
        detail: `Incident scan failed: ${err instanceof Error ? err.message : String(err)}`,
        riskLevel: "medium",
        workspaceId: SYSTEM_WORKSPACE_ID,
        contextSnapshot: {
          error: err instanceof Error ? err.message : String(err),
        },
      }).catch(() => {})
    }
  }, scanIntervalMs)

  return {
    stop: () => {
      stopped = true
      clearInterval(timer)
    },
  }
}

// 重新导出核心类型便于消费方使用
export { IncidentClassification }