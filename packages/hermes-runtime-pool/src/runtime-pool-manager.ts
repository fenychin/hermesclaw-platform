/**
 * RuntimePoolManager —— Hermes Runtime Pool 核心管理器
 *
 * 负责 Runtime 实例的租约全生命周期管理：创建租约、调用执行、心跳监控、
 * 租约回收、实例排空。本阶段为纯内存态实现，不依赖任何数据库或外部系统。
 *
 * ## 租约模式策略
 *
 * - **exclusive**：一个 workspace 内同一 capability 同时只能持有一个独占租约。
 *   若已有活跃独占租约，新请求直接拒绝（status: "rejected"），不排队。
 *   > 策略选择理由（MVP）：排队机制需要队列消费者和公平调度器，这些属于 M3
 *   > CapabilityBinding 阶段的工作。当前 MVP 阶段直接拒绝，调用方可根据
 *   > rejected 状态自行决定重试或降级。
 *
 * - **sticky**：若 workspace 已有同 capability 的 sticky 租约且未过期，直接复用
 *   并延长 expiresAt，不重复 provision。这减少了频繁创建/销毁实例的开销。
 *
 * - **ephemeral**：MVP 阶段不支持，返回 status: "rejected" 并说明原因。
 *
 * ## 并发安全（MVP 阶段）
 *
 * 使用基于 Map 的简单互斥锁（AsyncMutex）防止 createLease 竞态条件。
 * 这是单进程 MVP 简化方案 —— M9 生产化时需替换为 Redis 分布式锁，
 * 详见 docs/m2-concurrency-notes.md。
 *
 * ## 边界约束
 *
 * - 禁止 import Hermes 认知层业务逻辑（intent/workflow/policy）
 * - 禁止直接调用 OpenClaw Adapter
 * - 不实现 Session 逻辑（属于 M4）
 * - 不接入真实 Prisma 数据库
 *
 * @module hermes-runtime-pool
 */

import type {
  RuntimeLeaseRequest,
  RuntimeLease,
  RuntimeInvokeRequest,
  RuntimeInvokeResult,
  RuntimeHeartbeatEvent,
  RuntimeIncident,
} from "@hermesclaw/event-contracts"
import { RUNTIME_POOL_CONTRACT_VERSION } from "@hermesclaw/event-contracts"
import type {
  RuntimeProvisionerPort,
  LeaseStorePort,
  AuditLogWriter,
  ResourceProfile,
  RuntimeBindingSnapshot,
} from "./ports"
import { HeartbeatMonitor } from "./heartbeat-monitor"
import { InMemoryLeaseStore } from "./in-memory-lease-store"
import { InMemoryMockProvisioner } from "./mock-provisioner"

// ============================================================
// 内部类型
// ============================================================

/** 租约调用幂等缓存条目。 */
interface IdempotencyEntry {
  result: RuntimeInvokeResult
  createdAt: Date
}

/** 实例排空标记（runtimeId → true）。 */
type DrainingSet = Set<string>

// ============================================================
// 简单异步互斥锁（MVP 方案，M9 替换为分布式锁）
// ============================================================

/**
 * AsyncMutex —— 基于 Promise 链的简单互斥锁。
 *
 * 用于解决单进程内 createLease 的竞态条件（如两个请求同时争抢同一个
 * sticky 租约）。M9 生产化时需替换为 Redis 分布式锁（Redlock 或类似方案），
 * 因为多进程部署下内存锁无法跨进程互斥。
 */
class AsyncMutex {
  private locked = false
  private readonly queue: Array<() => void> = []

  async acquire(): Promise<void> {
    if (!this.locked) {
      this.locked = true
      return
    }
    return new Promise<void>((resolve) => {
      this.queue.push(resolve)
    })
  }

  release(): void {
    if (this.queue.length > 0) {
      const next = this.queue.shift()!
      next()
    } else {
      this.locked = false
    }
  }

  /** 在锁保护下执行异步操作。 */
  async run<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquire()
    try {
      return await fn()
    } finally {
      this.release()
    }
  }
}

// ============================================================
// Noop AuditLogWriter
// ============================================================

/**
 * NoopAuditLogWriter —— 空操作审计日志写入器。
 *
 * 将审计事件输出到 console.log。M6 阶段替换为真实 Prisma writeAuditLog。
 */
class NoopAuditLogWriter implements AuditLogWriter {
  async write(entry: import("./ports").AuditEntry): Promise<void> {
    // M2 阶段仅 console.log，M6 接入真实 AuditLog
    console.log(`[RuntimePool][Audit] ${entry.action} ${entry.targetType}:${entry.targetId} by ${entry.actor}`)
  }
}

// ============================================================
// RuntimePoolManager
// ============================================================

export interface RuntimePoolManagerOptions {
  /** Runtime 实例供应器（默认 InMemoryMockProvisioner）。 */
  provisioner?: RuntimeProvisionerPort
  /** 租约存储（默认 InMemoryLeaseStore）。 */
  leaseStore?: LeaseStorePort
  /** 心跳监控器（默认 HeartbeatMonitor）。 */
  heartbeatMonitor?: HeartbeatMonitor
  /** 审计日志写入器（默认 NoopAuditLogWriter）。 */
  auditLogWriter?: AuditLogWriter
  /** 心跳检查间隔（毫秒），默认 5000。 */
  heartbeatCheckIntervalMs?: number
}

export class RuntimePoolManager {
  private readonly provisioner: RuntimeProvisionerPort
  private readonly leaseStore: LeaseStorePort
  private readonly heartbeatMonitor: HeartbeatMonitor
  private readonly auditLog: AuditLogWriter

  /** runtimeId → capabilityKey 映射（补充 RuntimeLease 不直接携带 capabilityKey 的缺口）。 */
  private readonly capabilityMap = new Map<string, string>()

  /** 实例 drain 标记：被 drain 的 runtime 拒绝新租约分配。 */
  private readonly drainingInstances: DrainingSet = new Set()

  /** invoke 幂等缓存：idempotencyKey → { result, createdAt }。 */
  private readonly idempotencyCache = new Map<string, IdempotencyEntry>()

  /** 幂等缓存 TTL（毫秒），默认 300000（5 分钟）。 */
  private readonly idempotencyTtlMs = 300_000

  /** 内存态 incident 列表。 */
  private readonly incidents: RuntimeIncident[] = []

  /** 互斥锁 Map：key = `${workspaceId}:${capabilityKey}`。 */
  private readonly mutexes = new Map<string, AsyncMutex>()

  /** 心跳检查定时器引用（用于 shutdown）。 */
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null

  constructor(options: RuntimePoolManagerOptions = {}) {
    this.provisioner = options.provisioner ?? new InMemoryMockProvisioner()
    this.leaseStore = options.leaseStore ?? new InMemoryLeaseStore()
    this.heartbeatMonitor = options.heartbeatMonitor ?? new HeartbeatMonitor()
    this.auditLog = options.auditLogWriter ?? new NoopAuditLogWriter()

    // 注册心跳超时回调：超时或 dead → reclaimLease
    this.heartbeatMonitor.onTimeout(async (runtimeId, reason) => {
      await this.handleHeartbeatTimeout(runtimeId, reason)
    })

    // 启动心跳检查定时器
    const intervalMs = options.heartbeatCheckIntervalMs ?? 5000
    this.heartbeatTimer = setInterval(() => {
      void this.heartbeatMonitor.checkTimeouts()
    }, intervalMs)
  }

  // ============================================================
  // 公开 API：createLease
  // ============================================================

  /**
   * 申请一个 Runtime 实例租约。
   *
   * 全流程：
   * 1. 校验 leaseMode 合法性
   * 2. 使用互斥锁保护 workspace+capability 级别的竞态
   * 3. 按模式处理：
   *    - exclusive：检查是否已有活跃独占租约，有则拒绝
   *    - sticky：查找可复用租约，有则延长 expiresAt 并返回
   *    - ephemeral：MVP 阶段不支持，直接拒绝
   * 4. 无可用实例时，调用 Provisioner.provision 创建新实例
   * 5. 保存租约到 LeaseStore，记录 capability 映射
   * 6. 写入审计日志
   */
  async createLease(request: RuntimeLeaseRequest): Promise<RuntimeLease> {
    // 1. 校验 leaseMode
    if (request.leaseMode === "ephemeral") {
      const rejected: RuntimeLease = {
        leaseId: `lease-ephemeral-rejected-${Date.now()}`,
        runtimeId: "",
        workspaceId: request.workspaceId,
        leaseMode: "ephemeral",
        grantedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 1).toISOString(), // 满足 expiresAt > grantedAt
        providerVersion: "0.0.0",
        status: "rejected",
        reason: "ephemeral 模式暂未在 MVP 阶段支持，请使用 exclusive 或 sticky 模式",
        version: RUNTIME_POOL_CONTRACT_VERSION,
      }
      // rejects 虽非 grant 但仍写审计
      await this.auditLog.write({
        actor: "system",
        action: "runtime.lease.rejected",
        targetType: "runtime-lease",
        targetId: rejected.leaseId,
        detail: `ephemeral 模式不支持: ${request.capabilityKey}`,
        workspaceId: request.workspaceId,
      })
      return rejected
    }

    if (request.leaseMode !== "exclusive" && request.leaseMode !== "sticky") {
      const rejected: RuntimeLease = {
        leaseId: `lease-invalid-mode-${Date.now()}`,
        runtimeId: "",
        workspaceId: request.workspaceId,
        leaseMode: request.leaseMode,
        grantedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 1).toISOString(),
        providerVersion: "0.0.0",
        status: "rejected",
        reason: `不支持的 leaseMode: ${request.leaseMode}，仅接受 exclusive 或 sticky`,
        version: RUNTIME_POOL_CONTRACT_VERSION,
      }
      return rejected
    }

    // 2. 互斥锁：按 workspace + capability 粒度加锁
    const mutexKey = `${request.workspaceId}:${request.capabilityKey}`
    const mutex = this.getOrCreateMutex(mutexKey)

    return mutex.run(async () => {
      // 3a. exclusive 模式：检查互斥（通过 Manager 内部的 capabilityMap 辅助匹配）
      if (request.leaseMode === "exclusive") {
        const hasExclusive = await this.hasActiveExclusiveForCapability(
          request.workspaceId,
          request.capabilityKey
        )
        if (hasExclusive) {
          const rejected: RuntimeLease = {
            leaseId: `lease-exclusive-rejected-${Date.now()}`,
            runtimeId: "",
            workspaceId: request.workspaceId,
            leaseMode: "exclusive",
            grantedAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 1).toISOString(),
            providerVersion: "0.0.0",
            status: "rejected",
            reason: `workspace ${request.workspaceId} 已有 capability ${request.capabilityKey} 的活跃独占租约，MVP 阶段不排队，请稍后重试`,
            version: RUNTIME_POOL_CONTRACT_VERSION,
          }
          await this.auditLog.write({
            actor: "system",
            action: "runtime.lease.rejected",
            targetType: "runtime-lease",
            targetId: rejected.leaseId,
            detail: `exclusive 互斥拒绝: capability=${request.capabilityKey}`,
            workspaceId: request.workspaceId,
          })
          return rejected
        }
      }

      // 3b. sticky 模式：查找可复用租约（通过 Manager 内部 capabilityMap）
      if (request.leaseMode === "sticky") {
        const existing = await this.findReusableStickyLease(
          request.workspaceId,
          request.capabilityKey
        )
        if (existing) {
          const extendedExpiry = new Date(
            Math.max(
              Date.now() + request.resourceProfile.timeoutSec * 1000,
              new Date(existing.expiresAt).getTime()
            )
          ).toISOString()

          const renewed: RuntimeLease = {
            ...existing,
            leaseId: existing.leaseId,
            expiresAt: extendedExpiry,
            providerVersion: request.requiredVersion ?? existing.providerVersion,
          }
          await this.leaseStore.saveLease(renewed)
          await this.auditLog.write({
            actor: "system",
            action: "runtime.lease.renewed",
            targetType: "runtime-lease",
            targetId: renewed.leaseId,
            detail: `sticky 租约复用: capability=${request.capabilityKey}, runtimeId=${renewed.runtimeId}, 延长至 ${extendedExpiry}`,
            workspaceId: request.workspaceId,
          })
          return renewed
        }
      }

      // 4. 检查目标 instance 是否处于 draining
      // （新 provision 前无需检查，但分配现有实例时需要——此处为新 provision 路径，跳过）

      // 5. 无可复用实例，调用 Provisioner 创建新实例
      const spec: ResourceProfile = {
        cpu: request.resourceProfile.cpu,
        memoryMb: request.resourceProfile.memoryMb,
        timeoutSec: request.resourceProfile.timeoutSec,
        maxSessions: request.resourceProfile.maxSessions,
        workspaceId: request.workspaceId,
        capabilityKey: request.capabilityKey,
      }

      let runtimeId: string
      let providerVersion: string
      try {
        const handle = await this.provisioner.provision(spec)
        runtimeId = handle.runtimeId
        providerVersion = request.requiredVersion ?? "1.0.0"
      } catch (err) {
        const errorMsg = err instanceof Error ? err.message : String(err)
        const rejected: RuntimeLease = {
          leaseId: `lease-provision-failed-${Date.now()}`,
          runtimeId: "",
          workspaceId: request.workspaceId,
          leaseMode: request.leaseMode,
          grantedAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 1).toISOString(),
          providerVersion: "0.0.0",
          status: "rejected",
          reason: `Provision 失败: ${errorMsg}`,
          version: RUNTIME_POOL_CONTRACT_VERSION,
        }
        await this.auditLog.write({
          actor: "system",
          action: "runtime.lease.rejected",
          targetType: "runtime-lease",
          targetId: rejected.leaseId,
          detail: `provision 失败: ${errorMsg}`,
          workspaceId: request.workspaceId,
          riskLevel: "high",
        })
        return rejected
      }

      // 6. 构建租约对象
      const now = new Date()
      const expiresAt = new Date(now.getTime() + request.resourceProfile.timeoutSec * 1000)
      const leaseId = `lease-${runtimeId}-${Date.now()}`

      const lease: RuntimeLease = {
        leaseId,
        runtimeId,
        workspaceId: request.workspaceId,
        leaseMode: request.leaseMode,
        grantedAt: now.toISOString(),
        expiresAt: expiresAt.toISOString(),
        providerVersion,
        status: "granted",
        version: RUNTIME_POOL_CONTRACT_VERSION,
      }

      // 7. 保存状态
      await this.leaseStore.saveLease(lease)
      this.capabilityMap.set(runtimeId, request.capabilityKey)

      // 8. 审计日志
      await this.auditLog.write({
        actor: "system",
        action: "runtime.lease.granted",
        targetType: "runtime-lease",
        targetId: leaseId,
        detail: `租约授予: mode=${request.leaseMode}, capability=${request.capabilityKey}, runtimeId=${runtimeId}, expiresAt=${expiresAt.toISOString()}`,
        workspaceId: request.workspaceId,
      })

      return lease
    })
  }

  // ============================================================
  // 公开 API：invoke
  // ============================================================

  /**
   * 通过已授予租约调用 Runtime 实例。
   *
   * 流程：
   * 1. idempotencyKey 去重检查（缓存命中直接返回）
   * 2. 校验 leaseId 存在且未过期
   * 3. 执行占位模拟调用（本阶段不调用真实 Hermes）
   * 4. 缓存结果并返回
   */
  async invoke(request: RuntimeInvokeRequest): Promise<RuntimeInvokeResult> {
    // 1. 幂等去重
    const cached = this.idempotencyCache.get(request.idempotencyKey)
    if (cached) {
      // 检查是否过期
      if (Date.now() - cached.createdAt.getTime() < this.idempotencyTtlMs) {
        return { ...cached.result }
      }
      // 过期则删除，走正常执行路径
      this.idempotencyCache.delete(request.idempotencyKey)
    }

    // 2. 校验租约
    const lease = await this.leaseStore.getLease(request.leaseId)
    if (!lease) {
      const failed: RuntimeInvokeResult = {
        runtimeId: "",
        sessionId: request.sessionId ?? "",
        status: "failed",
        errorCode: "LEASE_NOT_FOUND",
        errorMessage: `租约 ${request.leaseId} 不存在`,
        version: RUNTIME_POOL_CONTRACT_VERSION,
      }
      return failed
    }

    if (lease.status !== "granted") {
      const failed: RuntimeInvokeResult = {
        runtimeId: lease.runtimeId,
        sessionId: request.sessionId ?? "",
        status: "failed",
        errorCode: "LEASE_NOT_ACTIVE",
        errorMessage: `租约 ${request.leaseId} 状态为 ${lease.status}，不是 granted`,
        version: RUNTIME_POOL_CONTRACT_VERSION,
      }
      return failed
    }

    if (new Date(lease.expiresAt).getTime() < Date.now()) {
      const failed: RuntimeInvokeResult = {
        runtimeId: lease.runtimeId,
        sessionId: request.sessionId ?? "",
        status: "failed",
        errorCode: "LEASE_EXPIRED",
        errorMessage: `租约 ${request.leaseId} 已于 ${lease.expiresAt} 过期`,
        version: RUNTIME_POOL_CONTRACT_VERSION,
      }
      return failed
    }

    // 3. 占位模拟执行（M2 阶段不调用真实 Hermes Agent）
    // M5 阶段在此处注入真实 Hermes Adapter 的 invoke 逻辑
    const result: RuntimeInvokeResult = {
      runtimeId: lease.runtimeId,
      sessionId: request.sessionId ?? `session-${Date.now()}`,
      status: "accepted",
      summaryRef: `summary-mock-${request.idempotencyKey}`,
      version: RUNTIME_POOL_CONTRACT_VERSION,
    }

    // 4. 缓存幂等结果
    this.idempotencyCache.set(request.idempotencyKey, {
      result,
      createdAt: new Date(),
    })

    // 清理过期幂等缓存（简单策略：每 100 次调用清理一次）
    if (this.idempotencyCache.size > 1000) {
      this.cleanupIdempotencyCache()
    }

    return result
  }

  // ============================================================
  // 公开 API：reportHeartbeat
  // ============================================================

  /**
   * 接收并处理 Runtime 实例的心跳上报。
   *
   * 若 status 为 "dead"，立即触发 reclaimLease 对该 runtime 下所有
   * 租约进行清理，并生成 RuntimeIncident 记录。
   */
  async reportHeartbeat(event: RuntimeHeartbeatEvent): Promise<void> {
    // 1. 记录心跳
    this.heartbeatMonitor.recordHeartbeat(event)

    // 2. 如果 draining，接受心跳但不做其他处理
    // （已在 drainInstance 中标记，心跳正常则可继续运行直到主动回收）

    // 3. 检查 dead 状态
    if (event.status === "dead") {
      this.heartbeatMonitor.checkDeadStatus(event.runtimeId)
    }
  }

  // ============================================================
  // 公开 API：reclaimLease
  // ============================================================

  /**
   * 回收一个租约。
   *
   * 1. 将租约状态置为 expired
   * 2. 若该 runtime 下无其他活跃租约，调用 Provisioner.terminate
   * 3. 清理 capability 映射和心跳记录
   * 4. 写入审计日志
   */
  async reclaimLease(leaseId: string): Promise<void> {
    const lease = await this.leaseStore.getLease(leaseId)
    if (!lease) return // 租约不存在，静默返回

    if (lease.status === "expired" || lease.status === "rejected") {
      return // 已回收，幂等
    }

    // 1. 更新状态为 expired
    await this.leaseStore.updateLeaseStatus(leaseId, "expired", "主动回收")

    // 2. 检查该 runtime 是否还有其他活跃租约
    const siblingLeaseIds = await this.leaseStore.listLeaseIdsByRuntime(lease.runtimeId)
    const hasOtherActive = siblingLeaseIds.some((id) => id !== leaseId)

    if (!hasOtherActive) {
      // 无其他活跃租约 → 终止实例
      try {
        await this.provisioner.terminate(lease.runtimeId)
      } catch (err) {
        // terminate 失败不阻断 reclaim 流程
        console.error(
          `[RuntimePoolManager] terminate 失败 runtimeId=${lease.runtimeId}:`,
          err instanceof Error ? err.message : String(err)
        )
      }
      this.capabilityMap.delete(lease.runtimeId)
      this.heartbeatMonitor.removeRecord(lease.runtimeId)
    }

    // 4. 审计日志
    await this.auditLog.write({
      actor: "system",
      action: "runtime.lease.reclaimed",
      targetType: "runtime-lease",
      targetId: leaseId,
      detail: `租约回收: runtimeId=${lease.runtimeId}, mode=${lease.leaseMode}`,
      workspaceId: lease.workspaceId,
    })
  }

  // ============================================================
  // 公开 API：drainInstance
  // ============================================================

  /**
   * 将指定 Runtime 实例标记为 draining（优雅排空）。
   *
   * - 标记后拒绝新租约分配到该实例
   * - 已有租约可继续执行直到自然过期或被 reclaim
   * - 写入审计日志
   */
  async drainInstance(runtimeId: string): Promise<void> {
    this.drainingInstances.add(runtimeId)

    const capabilityKey = this.capabilityMap.get(runtimeId) ?? "unknown"

    await this.auditLog.write({
      actor: "system",
      action: "runtime.instance.draining",
      targetType: "runtime-instance",
      targetId: runtimeId,
      detail: `实例排空: capability=${capabilityKey}, 仍允许已有租约完成`,
      workspaceId: "", // drain 可能跨 workspace
    })
  }

  // ============================================================
  // 公开 API：listIncidents
  // ============================================================

  /** 返回内存态 RuntimeIncident 列表（供测试和后续 AuditLog 接入使用）。 */
  listIncidents(): RuntimeIncident[] {
    return [...this.incidents]
  }

  // ============================================================
  // 公开 API：isDraining
  // ============================================================

  /** 检查指定 runtime 是否处于 draining 状态。 */
  isDraining(runtimeId: string): boolean {
    return this.drainingInstances.has(runtimeId)
  }

  // ============================================================
  // 公开 API：getBindingSnapshot（M3 新增，纯只读查询）
  // ============================================================

  /**
   * 查询指定 workspace + capabilityKey 当前绑定的 Runtime 实例的快照信息。
   *
   * 本方法为 M2 → M3 CapabilityBinding 的桥接方法，纯只读，不修改任何内部状态。
   * 调用方（Capability Registry）使用此方法获取绑定 runtime 的实时健康状态。
   *
   * @param workspaceId - 工作区 ID
   * @param capabilityKey - 能力键
   * @returns 绑定快照（含 runtime 健康状态和租约信息），若该 capability 无绑定实例则返回 null
   */
  async getBindingSnapshot(
    workspaceId: string,
    capabilityKey: string
  ): Promise<RuntimeBindingSnapshot | null> {
    // 1. 在内部 capabilityMap 中查找该 capability 对应的 runtimeId
    let runtimeId: string | undefined
    for (const [rtId, cap] of this.capabilityMap.entries()) {
      if (cap === capabilityKey) {
        runtimeId = rtId
        break
      }
    }

    if (!runtimeId) {
      return null
    }

    // 2. 获取心跳记录（若存在）
    const heartbeatRecord = this.heartbeatMonitor.getRecord(runtimeId)

    // 3. 获取该 runtime 下的活跃租约列表
    const activeLeaseIds = await this.leaseStore.listLeaseIdsByRuntime(runtimeId)

    // 4. 判断健康状态
    let runtimeHealthStatus: "healthy" | "degraded" | "unavailable" | "unknown" = "unknown"
    if (heartbeatRecord) {
      const msSinceLast = this.heartbeatMonitor.msSinceLastHeartbeat(runtimeId)
      if (heartbeatRecord.status === "dead") {
        runtimeHealthStatus = "unavailable"
      } else if (heartbeatRecord.status === "degraded" || heartbeatRecord.status === "blocked") {
        runtimeHealthStatus = "degraded"
      } else if (heartbeatRecord.status === "draining") {
        runtimeHealthStatus = "degraded"
      } else if (msSinceLast > (HeartbeatMonitor.DEFAULT_TIMEOUT_MS)) {
        // 心跳超时但尚未被 checkTimeouts 回收 → 降级
        runtimeHealthStatus = "degraded"
      } else {
        runtimeHealthStatus = "healthy"
      }
    }

    // 5. 构造并返回快照
    return {
      runtimeId,
      workspaceId,
      runtimeHealthStatus,
      activeLeaseCount: activeLeaseIds.length,
      lastHeartbeatAt: heartbeatRecord?.lastHeartbeatAt ?? null,
      isDraining: this.drainingInstances.has(runtimeId),
    }
  }

  // ============================================================
  // 公开 API：shutdown
  // ============================================================

  /** 停止心跳检查定时器，清理资源。 */
  shutdown(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
  }

  // ============================================================
  // 内部方法
  // ============================================================

  /** 获取或创建按 workspace:capability 分片的互斥锁。 */
  private getOrCreateMutex(key: string): AsyncMutex {
    let mutex = this.mutexes.get(key)
    if (!mutex) {
      mutex = new AsyncMutex()
      this.mutexes.set(key, mutex)
    }
    return mutex
  }

  /**
   * 处理心跳超时/死亡：回收该 runtime 下所有租约并生成 incident。
   *
   * 这是 HeartbeatMonitor.onTimeout 的回调实现。
   */
  private async handleHeartbeatTimeout(runtimeId: string, reason: string): Promise<void> {
    // 1. 获取该 runtime 下所有活跃租约
    const leaseIds = await this.leaseStore.listLeaseIdsByRuntime(runtimeId)

    // 2. 逐个回收
    for (const leaseId of leaseIds) {
      await this.reclaimLease(leaseId)
    }

    // 3. 生成 incident
    const incident: RuntimeIncident = {
      incidentId: `incident-${runtimeId}-${Date.now()}`,
      runtimeId,
      severity: "high",
      reason,
      openedAt: new Date().toISOString(),
      version: RUNTIME_POOL_CONTRACT_VERSION,
    }
    this.incidents.push(incident)

    // 4. 审计日志（预留接口，本阶段写入 console）
    await this.auditLog.write({
      actor: "system",
      action: "runtime.incident.created",
      targetType: "runtime-incident",
      targetId: incident.incidentId,
      detail: `心跳异常触发: ${reason}`,
      riskLevel: "high",
      workspaceId: "",
    })
  }

  /** 清理过期的幂等缓存条目。 */
  private cleanupIdempotencyCache(): void {
    const now = Date.now()
    for (const [key, entry] of this.idempotencyCache.entries()) {
      if (now - entry.createdAt.getTime() > this.idempotencyTtlMs) {
        this.idempotencyCache.delete(key)
      }
    }
  }

  /**
   * 检查指定 workspace 是否已有某 capability 的活跃独占租约。
   * 通过内部 capabilityMap 映射（RuntimeLease 不直接携带 capabilityKey）。
   */
  private async hasActiveExclusiveForCapability(
    workspaceId: string,
    capabilityKey: string
  ): Promise<boolean> {
    const leases = await this.leaseStore.listActiveLeasesByWorkspace(workspaceId)
    for (const lease of leases) {
      if (lease.leaseMode !== "exclusive" || lease.status !== "granted") continue
      const cap = this.capabilityMap.get(lease.runtimeId)
      if (cap === capabilityKey) return true
    }
    return false
  }

  /**
   * 查找指定 workspace + capabilityKey 的可复用 sticky 租约。
   * 通过内部 capabilityMap 映射（RuntimeLease 不直接携带 capabilityKey）。
   */
  private async findReusableStickyLease(
    workspaceId: string,
    capabilityKey: string
  ): Promise<RuntimeLease | undefined> {
    const leases = await this.leaseStore.listActiveLeasesByWorkspace(workspaceId)
    const now = new Date()
    for (const lease of leases) {
      if (lease.leaseMode !== "sticky" || lease.status !== "granted") continue
      if (new Date(lease.expiresAt).getTime() <= now.getTime()) continue
      const cap = this.capabilityMap.get(lease.runtimeId)
      if (cap === capabilityKey) return lease
    }
    return undefined
  }
}
