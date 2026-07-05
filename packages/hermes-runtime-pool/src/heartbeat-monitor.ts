/**
 * HeartbeatMonitor —— 心跳状态监控与超时检测
 *
 * 负责追踪每个 Runtime 实例的最后心跳时间，检测超时并触发 reclaim。
 * 本阶段使用内存 Map 存储心跳记录，M6 阶段替换为 Prisma RuntimeHeartbeat 表。
 *
 * 设计要点：
 * - 心跳超时阈值可配置（默认 30s），支持按 capability 差异化（M5+）
 * - status 为 "dead" 的心跳立即触发 reclaim，不等超时
 * - 支持注入 onTimeout 回调，由 RuntimePoolManager 注册 reclaim 逻辑
 *
 * @module hermes-runtime-pool
 */

import type { RuntimeHeartbeatEvent } from "@hermesclaw/event-contracts"

// ============================================================
// 类型
// ============================================================

/** 心跳记录（内部存储格式）。 */
export interface HeartbeatRecord {
  runtimeId: string
  workspaceId: string
  /** 最近一次上报的健康状态。 */
  status: string
  /** CPU 使用率。 */
  cpuPct: number
  /** 内存使用（MB）。 */
  memoryMb: number
  /** 活跃会话数。 */
  activeSessionCount: number
  /** 最近一次心跳时间。 */
  lastHeartbeatAt: Date
  /** 是否存在未关闭事件。 */
  incidentOpen: boolean
}

export interface HeartbeatMonitorOptions {
  /**
   * 心跳超时阈值（毫秒）。默认 30_000（30 秒）。
   * M5+ 可改为按 capability 配置的 Map<string, number>。
   */
  heartbeatTimeoutMs?: number
}

// ============================================================
// 实现
// ============================================================

/**
 * HeartbeatMonitor —— 心跳状态监控器。
 *
 * 追踪每个 Runtime 实例的心跳状态。不直接执行 reclaim —— 而是通过回调模式
 * 将超时/死亡事件通知给 RuntimePoolManager，由后者统一处理租约回收和实例销毁。
 */
export class HeartbeatMonitor {
  /** 默认心跳超时阈值（30 秒）。M5 按 capability 差异化配置时改为构造参数传入。 */
  static readonly DEFAULT_TIMEOUT_MS = 30_000

  private readonly timeoutMs: number
  private readonly records = new Map<string, HeartbeatRecord>()

  /** 超时回调：当心跳超时或收到 dead 状态时调用。 */
  private onTimeoutCallback: ((runtimeId: string, reason: string) => Promise<void>) | null = null

  constructor(options: HeartbeatMonitorOptions = {}) {
    this.timeoutMs = options.heartbeatTimeoutMs ?? HeartbeatMonitor.DEFAULT_TIMEOUT_MS
  }

  /**
   * 注册心跳超时回调。
   * RuntimePoolManager 在构造时调用此方法注入 reclaim 逻辑。
   */
  onTimeout(handler: (runtimeId: string, reason: string) => Promise<void>): void {
    this.onTimeoutCallback = handler
  }

  /**
   * 记录一次心跳事件。
   *
   * 流程：
   * 1. 更新该 runtime 的心跳记录
   * 2. 若 status 为 "dead"，立即触发超时回调（不等待定时检查）
   * 3. 否则仅更新记录，由 checkTimeouts() 周期性检查
   */
  recordHeartbeat(event: RuntimeHeartbeatEvent): void {
    const record: HeartbeatRecord = {
      runtimeId: event.runtimeId,
      workspaceId: event.workspaceId,
      status: event.status,
      cpuPct: event.cpuPct,
      memoryMb: event.memoryMb,
      activeSessionCount: event.activeSessionCount,
      lastHeartbeatAt: new Date(event.lastProgressAt),
      incidentOpen: event.incidentOpen,
    }
    this.records.set(event.runtimeId, record)
  }

  /**
   * 立即检查刚记录的心跳是否触发 dead 状态。
   * 在 recordHeartbeat 之后调用，若 status === "dead" 则异步触发回调。
   *
   * 注意：此方法异步触发回调但不等待完成（fire-and-forget），
   *      避免阻塞心跳上报的响应路径。
   */
  checkDeadStatus(runtimeId: string): void {
    const record = this.records.get(runtimeId)
    if (!record) return

    if (record.status === "dead") {
      // Fire-and-forget：不阻塞心跳上报响应
      void this.invokeTimeout(runtimeId, `Runtime ${runtimeId} reported status=dead`)
    }
  }

  /**
   * 周期性检查所有已记录 runtime 的心跳超时情况。
   *
   * 遍历所有记录，若 `now - lastHeartbeatAt > timeoutMs`，
   * 触发 onTimeout 回调进行 reclaim。
   *
   * 调用方（RuntimePoolManager）应通过 setInterval 周期性调用此方法。
   *
   * @returns 超时的 runtimeId 列表
   */
  async checkTimeouts(): Promise<string[]> {
    const now = Date.now()
    const timedOut: string[] = []

    for (const [runtimeId, record] of this.records.entries()) {
      const elapsed = now - record.lastHeartbeatAt.getTime()
      if (elapsed > this.timeoutMs) {
        timedOut.push(runtimeId)
        await this.invokeTimeout(
          runtimeId,
          `Heartbeat timeout: last heartbeat was ${elapsed}ms ago (threshold: ${this.timeoutMs}ms)`
        )
      }
    }

    return timedOut
  }

  /**
   * 计算指定 runtime 自上次心跳以来的时间（毫秒）。
   * @returns 距上次心跳的毫秒数，若未记录则返回 -1
   */
  msSinceLastHeartbeat(runtimeId: string): number {
    const record = this.records.get(runtimeId)
    if (!record) return -1
    return Date.now() - record.lastHeartbeatAt.getTime()
  }

  /** 获取指定 runtime 的心跳记录。 */
  getRecord(runtimeId: string): HeartbeatRecord | undefined {
    return this.records.get(runtimeId)
  }

  /** 移除指定 runtime 的心跳记录（用于 reclaim 后清理）。 */
  removeRecord(runtimeId: string): void {
    this.records.delete(runtimeId)
  }

  /** 返回当前追踪的 runtime 数量。 */
  getTrackedCount(): number {
    return this.records.size
  }

  // ============================================================
  // 内部方法
  // ============================================================

  private async invokeTimeout(runtimeId: string, reason: string): Promise<void> {
    if (this.onTimeoutCallback) {
      try {
        await this.onTimeoutCallback(runtimeId, reason)
      } catch (err) {
        // 回调异常不应影响监控器本身
        console.error(
          `[HeartbeatMonitor] 超时回调执行失败 runtimeId=${runtimeId}:`,
          err instanceof Error ? err.message : String(err)
        )
      }
    }
  }
}
