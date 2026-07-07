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
 * - **ephemeral**：MVP 阶段不支持。
 *   - 当前实现：`createLease` 中显式返回 `status: "rejected"`，
 *     leaseId 形如 `lease-ephemeral-rejected-${timestamp}`,
 *     reason: `"ephemeral 模式暂未在 MVP 阶段支持，请使用 exclusive 或 sticky 模式"`。
 *     该 rejected 路径会写入 auditLog（保留治理留痕）。
 *   - M12 待办：spawn 一次性 Hermes Agent（短生命周期）+ 5min TTL + auto-reclaim，
 *     接入 RuntimeApprovalPort（高风险审批前置于 CapabilityBinding 阶段）。
 *     现已在 runtime-pool-manager.ts:308 实现 rejection 路径，等待 M12 接入。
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
  RuntimeApprovalPort,
  HighRiskOperationType,
  RuntimeApprovalRequestResult,
  ApprovedActionExecutionResult,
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
  /**
   * M6 新增：是否在构造时自动初始化（启动心跳定时器）。
   * - true（默认）：保持 M2-M5 向后兼容，InMemoryLeaseStore 用户无需修改
   * - false：用于 PrismaLeaseStore 场景——调用方需要先构造 Manager，
   *   再调用 init() 执行 recoverOnStartup() + 启动心跳定时器
   */
  autoInit?: boolean
  /**
   * M6 新增：是否跳过 recoverOnStartup（默认为 true，因为 InMemoryLeaseStore
   * 没有持久化数据可恢复）。使用 PrismaLeaseStore 时应设为 false。
   */
  skipRecovery?: boolean
  /**
   * M7 新增：审批桥接端口（可选）。
   *
   * 用于高风险操作的事前审批前置拦截。若不传入，则四个高风险方法
   * （grantCrossTenantException / increaseGlobalQuota / forcePreemptLease /
   * manualTerminateRuntime）会直接抛出错误，要求调用方提供审批端口。
   *
   * 正常 createLease / 自动 reclaim 路径不受影响，不依赖此端口。
   */
  approvalPort?: RuntimeApprovalPort
}

export class RuntimePoolManager {
  private readonly provisioner: RuntimeProvisionerPort
  private readonly leaseStore: LeaseStorePort
  private readonly heartbeatMonitor: HeartbeatMonitor
  private readonly auditLog: AuditLogWriter

  /**
   * M7 新增：审批桥接端口（可选）。
   * 若未传入，四个高风险方法会直接抛出错误，要求调用方提供审批端口。
   */
  private readonly approvalPort: RuntimeApprovalPort | undefined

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

  /** M6 新增：初始化完成标记，用于防重入 recoverOnStartup。 */
  private initialized = false

  // ============================================================
  // M7 新增：审批检查点内部注册表
  // ============================================================

  /**
   * 待审批检查点注册表：checkpointId → RuntimeApprovalRequestResult。
   *
   * 四个高风险方法在调用 approvalPort.requestApproval 后，将结果注册到此 Map。
   * executeGrantedAction 从中查找对应的审批请求，执行底层操作。
   *
   * 注意：这是进程内存态注册表，进程重启后丢失。生产环境中应持久化到 DB。
   */
  private readonly pendingApprovals = new Map<string, RuntimeApprovalRequestResult>()

  /**
   * 审批通过的执行器注册表：checkpointId → 执行函数。
   *
   * 四个高风险方法在注册 pendingApprovals 时同步注册对应的执行器。
   * executeGrantedAction 从中查找执行器进行真正的底层操作。
   */
  private readonly approvalExecutors = new Map<string, () => Promise<ApprovedActionExecutionResult>>()

  /**
   * 补偿器注册表：checkpointId → 补偿函数。
   *
   * 执行失败后调用对应补偿器进行回滚。
   */
  private readonly approvalCompensators = new Map<string, (error: string) => Promise<void>>()

  constructor(options: RuntimePoolManagerOptions = {}) {
    this.provisioner = options.provisioner ?? new InMemoryMockProvisioner()
    this.leaseStore = options.leaseStore ?? new InMemoryLeaseStore()
    this.heartbeatMonitor = options.heartbeatMonitor ?? new HeartbeatMonitor()
    this.auditLog = options.auditLogWriter ?? new NoopAuditLogWriter()
    this.approvalPort = options.approvalPort   // M7: 审批桥接（可选）

    // 注册心跳超时回调：超时或 dead → reclaimLease
    this.heartbeatMonitor.onTimeout(async (runtimeId, reason) => {
      await this.handleHeartbeatTimeout(runtimeId, reason)
    })

    // 向后兼容：默认 autoInit=true，构造时立即启动心跳定时器
    //（M2-M5 的行为）。PrismaLeaseStore 模式设置 autoInit=false，
    // 由调用方在 recoverOnStartup() 之后显式调用 init()。
    if (options.autoInit !== false) {
      const intervalMs = options.heartbeatCheckIntervalMs ?? 5000
      this.heartbeatTimer = setInterval(() => {
        void this.heartbeatMonitor.checkTimeouts()
      }, intervalMs)
    }
  }

  /**
   * M6 新增：初始化方法。
   *
   * 调用 recoverOnStartup()（如果需要）并启动心跳检查定时器。
   * 调用方应在构造 RuntimePoolManager 后立即调用此方法，确保从持久化存储恢复
   * 活跃租约后再启动心跳定时器。
   *
   * 如果 Store 是 InMemoryLeaseStore（无可恢复数据），recoverOnStartup 为空操作，
   * 直接启动心跳定时器。
   *
   * @param provisioner - 可选的 Provisioner 引用（用于裸进程模式的 healthCheck）。
   *   若未提供，使用 Manager 内部的 provisioner。
   */
  async init(provisioner?: RuntimeProvisionerPort): Promise<void> {
    if (this.initialized) return
    this.initialized = true

    // 执行租约恢复（子类可覆盖，InMemoryLeaseStore 无恢复需求）
    await this.recoverOnStartup(provisioner ?? this.provisioner)

    // 启动心跳检查定时器
    const intervalMs = 5000 // 默认 5 秒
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
          await this.leaseStore.saveLease(renewed, request.capabilityKey)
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

      // 4. RP-06：配额审批门禁检查
      // 若 approvalPort 提供了 checkLeaseQuota，且判定需要审批，则返回 pending_approval
      if (this.approvalPort?.checkLeaseQuota) {
        const quotaCheck = await this.approvalPort.checkLeaseQuota(request)
        if (quotaCheck.needsApproval) {
          const pendingLease: RuntimeLease = {
            leaseId: `lease-pending-${Date.now()}`,
            runtimeId: "",
            workspaceId: request.workspaceId,
            leaseMode: request.leaseMode,
            grantedAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + request.resourceProfile.timeoutSec * 1000).toISOString(),
            providerVersion: "0.0.0",
            status: "pending_approval",
            reason: quotaCheck.reason || "超出工作区并发租约配额，等待审批",
            version: RUNTIME_POOL_CONTRACT_VERSION,
          }
          await this.auditLog.write({
            actor: "system",
            action: "runtime.lease.pending_approval",
            targetType: "runtime-lease",
            targetId: pendingLease.leaseId,
            detail: `createLease 需审批: capability=${request.capabilityKey}, mode=${request.leaseMode}, checkpointId=${quotaCheck.checkpointId || "N/A"}`,
            workspaceId: request.workspaceId,
            riskLevel: "medium",
          })
          return pendingLease
        }
      }

      // 5. 检查目标 instance 是否处于 draining
      // （新 provision 前无需检查，但分配现有实例时需要——此处为新 provision 路径，跳过）

      // 6. 无可复用实例，调用 Provisioner 创建新实例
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

      // 7. 构建租约对象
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

      // 8. 保存状态
      await this.leaseStore.saveLease(lease, request.capabilityKey)
      this.capabilityMap.set(runtimeId, request.capabilityKey)

      // 9. 审计日志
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

    // M6: 如果 Store 支持持久化心跳，异步写入（fire-and-forget）
    const storeAny = this.leaseStore as unknown as Record<string, unknown>
    if (typeof storeAny.saveHeartbeat === "function") {
      void (storeAny.saveHeartbeat as (e: RuntimeHeartbeatEvent) => Promise<void>)(event)
    }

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
  // M7 新增：高风险操作审批前置拦截
  // ============================================================
  //
  // 以下四个方法对应 Hermes 侧的四种高风险操作。
  // 每个方法：
  // 1. 校验 approvalPort 是否存在（无审批端口则拒绝操作）
  // 2. 构建审批 payload 快照
  // 3. 通过 approvalPort.requestApproval 发起事前阻塞审批
  // 4. 注册执行器（审批通过后的真正操作）
  // 5. 注册补偿器（执行失败后的回滚）
  // 6. 返回 RuntimeApprovalRequestResult（status=pending），不立即执行
  //
  // 审批通过后，外部系统调用 executeGrantedAction(checkpointId) 触发
  // 真正的底层操作。正常 createLease / 自动 reclaim 路径不受影响。
  // ============================================================

  /**
   * 跨租户隔离例外：允许 workspace 访问其他租户的 capability。
   *
   * 这是最危险的操作之一（riskLevel="critical"），打破多租户隔离边界。
   * 审批通过后才执行：在内部 capabilityMap 中注册跨租户映射。
   *
   * @param workspaceId - 发起者 workspace
   * @param targetWorkspaceId - 目标 workspace（被访问方）
   * @param capabilityKey - 需要跨租户访问的能力键
   * @param requestedBy - 发起者标识
   * @returns RuntimeApprovalRequestResult（status=pending）
   */
  async grantCrossTenantException(
    workspaceId: string,
    targetWorkspaceId: string,
    capabilityKey: string,
    requestedBy: string,
  ): Promise<RuntimeApprovalRequestResult> {
    this.ensureApprovalPort("grantCrossTenantException")

    const payload: Record<string, unknown> = {
      targetWorkspaceId,
      capabilityKey,
      exceptionType: "cross_tenant_isolation",
    }

    const approvalResult = await this.approvalPort!.requestApproval({
      operationType: "runtime.cross_tenant_isolation_exception",
      workspaceId,
      requestedBy,
      payload,
    })

    const result: RuntimeApprovalRequestResult = {
      checkpointId: approvalResult.checkpointId,
      status: "pending",
      operationType: "runtime.cross_tenant_isolation_exception",
      workspaceId,
      requestedBy,
      requestedAt: new Date().toISOString(),
    }

    // 注册到内存态待审批表
    this.pendingApprovals.set(approvalResult.checkpointId, result)

    // 注册执行器：审批通过后真正执行
    this.approvalExecutors.set(approvalResult.checkpointId, async () => {
      try {
        // 在 capabilityMap 中注册跨租户例外映射（以 "cross-tenant" 为前缀的虚拟 runtimeId）
        const crossTenantRuntimeId = `cross-tenant-${targetWorkspaceId}-${capabilityKey}`
        this.capabilityMap.set(crossTenantRuntimeId, capabilityKey)

        await this.auditLog.write({
          actor: requestedBy,
          action: "runtime.cross_tenant_isolation_exception",
          targetType: "cross-tenant-exception",
          targetId: crossTenantRuntimeId,
          detail: `跨租户隔离例外已授予: ${workspaceId} → ${targetWorkspaceId} (capability=${capabilityKey})`,
          riskLevel: "critical",
          workspaceId,
        })

        return {
          success: true,
          operationType: "runtime.cross_tenant_isolation_exception" as HighRiskOperationType,
          result: { crossTenantRuntimeId, targetWorkspaceId, capabilityKey },
        }
      } catch (err) {
        const errorMsg = err instanceof Error ? err.message : String(err)
        return {
          success: false,
          operationType: "runtime.cross_tenant_isolation_exception" as HighRiskOperationType,
          error: errorMsg,
        }
      }
    })

    // 注册补偿器：执行失败后回滚
    this.approvalCompensators.set(approvalResult.checkpointId, async (error: string) => {
      // 清理 capabilityMap 中的跨租户映射
      const crossTenantRuntimeId = `cross-tenant-${targetWorkspaceId}-${capabilityKey}`
      this.capabilityMap.delete(crossTenantRuntimeId)

      await this.auditLog.write({
        actor: "system",
        action: "runtime.cross_tenant_isolation_exception.rollback",
        targetType: "cross-tenant-exception",
        targetId: crossTenantRuntimeId,
        detail: `跨租户隔离例外已回滚: ${workspaceId} → ${targetWorkspaceId} (capability=${capabilityKey}), 原因: ${error}`,
        riskLevel: "high",
        workspaceId,
      })
    })

    return result
  }

  /**
   * Runtime Pool 全局配额上调：增加 workspace 级别的最大 runtime 实例数。
   *
   * 审批通过后才执行：更新内部配额配置。
   *
   * @param workspaceId - 目标 workspace
   * @param newMaxInstances - 新的最大实例数上限
   * @param requestedBy - 发起者标识
   * @param currentMaxInstances - 当前配额上限（可选，用于审计对比）
   * @returns RuntimeApprovalRequestResult（status=pending）
   */
  async increaseGlobalQuota(
    workspaceId: string,
    newMaxInstances: number,
    requestedBy: string,
    currentMaxInstances?: number,
  ): Promise<RuntimeApprovalRequestResult> {
    this.ensureApprovalPort("increaseGlobalQuota")

    const payload: Record<string, unknown> = {
      newMaxInstances,
      currentMaxInstances: currentMaxInstances ?? "unknown",
    }

    const approvalResult = await this.approvalPort!.requestApproval({
      operationType: "runtime.global_quota_increase",
      workspaceId,
      requestedBy,
      payload,
    })

    const result: RuntimeApprovalRequestResult = {
      checkpointId: approvalResult.checkpointId,
      status: "pending",
      operationType: "runtime.global_quota_increase",
      workspaceId,
      requestedBy,
      requestedAt: new Date().toISOString(),
    }

    this.pendingApprovals.set(approvalResult.checkpointId, result)

    // 存储当前配额快照用于回滚
    const previousQuota = currentMaxInstances

    this.approvalExecutors.set(approvalResult.checkpointId, async () => {
      try {
        // 更新配额：通过 LeaseStore 的扩展属性（若支持配额管理）
        // MVP 阶段：仅写入审计日志，实际配额管理由 WorkspaceContext 层实现
        const storeAny = this.leaseStore as unknown as Record<string, unknown>
        if (typeof storeAny.setWorkspaceQuota === "function") {
          await (storeAny.setWorkspaceQuota as (ws: string, max: number) => Promise<void>)(
            workspaceId, newMaxInstances
          )
        }

        await this.auditLog.write({
          actor: requestedBy,
          action: "runtime.global_quota_increase",
          targetType: "runtime-quota",
          targetId: workspaceId,
          detail: `全局配额上调: workspace=${workspaceId}, ${previousQuota ?? "?"} → ${newMaxInstances}`,
          riskLevel: "medium",
          workspaceId,
        })

        return {
          success: true,
          operationType: "runtime.global_quota_increase" as HighRiskOperationType,
          result: { workspaceId, newMaxInstances, previousQuota },
        }
      } catch (err) {
        const errorMsg = err instanceof Error ? err.message : String(err)
        return {
          success: false,
          operationType: "runtime.global_quota_increase" as HighRiskOperationType,
          error: errorMsg,
        }
      }
    })

    this.approvalCompensators.set(approvalResult.checkpointId, async (error: string) => {
      // 回滚：恢复旧配额
      if (previousQuota !== undefined) {
        const storeAny = this.leaseStore as unknown as Record<string, unknown>
        if (typeof storeAny.setWorkspaceQuota === "function") {
          await (storeAny.setWorkspaceQuota as (ws: string, max: number) => Promise<void>)(
            workspaceId, previousQuota
          )
        }
      }

      await this.auditLog.write({
        actor: "system",
        action: "runtime.global_quota_increase.rollback",
        targetType: "runtime-quota",
        targetId: workspaceId,
        detail: `全局配额回滚: workspace=${workspaceId}, 恢复至 ${previousQuota ?? "?"}, 原因: ${error}`,
        riskLevel: "medium",
        workspaceId,
      })
    })

    return result
  }

  /**
   * 强制抢占其他租户的 exclusive 租约。
   *
   * 审批通过后才执行：先 reclaim 目标租约，再为请求方创建新租约。
   *
   * @param targetLeaseId - 要抢占的目标租约 ID
   * @param requestedBy - 发起者标识
   * @returns RuntimeApprovalRequestResult（status=pending）
   */
  async forcePreemptLease(
    targetLeaseId: string,
    requestedBy: string,
  ): Promise<RuntimeApprovalRequestResult> {
    this.ensureApprovalPort("forcePreemptLease")

    // 读取目标租约信息用于审计
    const targetLease = await this.leaseStore.getLease(targetLeaseId)

    const payload: Record<string, unknown> = {
      targetLeaseId,
      targetRuntimeId: targetLease?.runtimeId ?? "unknown",
      targetWorkspaceId: targetLease?.workspaceId ?? "unknown",
      targetLeaseMode: targetLease?.leaseMode ?? "unknown",
    }

    const approvalResult = await this.approvalPort!.requestApproval({
      operationType: "runtime.force_preempt_exclusive_lease",
      workspaceId: targetLease?.workspaceId ?? "",
      requestedBy,
      payload,
    })

    const result: RuntimeApprovalRequestResult = {
      checkpointId: approvalResult.checkpointId,
      status: "pending",
      operationType: "runtime.force_preempt_exclusive_lease",
      workspaceId: targetLease?.workspaceId ?? "",
      requestedBy,
      requestedAt: new Date().toISOString(),
    }

    this.pendingApprovals.set(approvalResult.checkpointId, result)

    // 快照目标租约信息供补偿使用
    const targetLeaseSnapshot = targetLease

    this.approvalExecutors.set(approvalResult.checkpointId, async () => {
      if (!targetLeaseSnapshot) {
        return {
          success: false,
          operationType: "runtime.force_preempt_exclusive_lease" as HighRiskOperationType,
          error: `目标租约 ${targetLeaseId} 不存在`,
        }
      }

      try {
        // 回收目标独占租约
        await this.reclaimLease(targetLeaseId)

        await this.auditLog.write({
          actor: requestedBy,
          action: "runtime.force_preempt_exclusive_lease",
          targetType: "runtime-lease",
          targetId: targetLeaseId,
          detail: `强制抢占独占租约: leaseId=${targetLeaseId}, runtimeId=${targetLeaseSnapshot.runtimeId}, ` +
            `原持有者=${targetLeaseSnapshot.workspaceId}`,
          riskLevel: "high",
          workspaceId: targetLeaseSnapshot.workspaceId,
        })

        return {
          success: true,
          operationType: "runtime.force_preempt_exclusive_lease" as HighRiskOperationType,
          result: {
            preemptedLeaseId: targetLeaseId,
            preemptedRuntimeId: targetLeaseSnapshot.runtimeId,
            previousHolder: targetLeaseSnapshot.workspaceId,
          },
        }
      } catch (err) {
        const errorMsg = err instanceof Error ? err.message : String(err)
        return {
          success: false,
          operationType: "runtime.force_preempt_exclusive_lease" as HighRiskOperationType,
          error: errorMsg,
        }
      }
    })

    this.approvalCompensators.set(approvalResult.checkpointId, async (error: string) => {
      // 抢占执行失败——reclaimLease 内已做幂等处理，此处主要记录审计
      await this.auditLog.write({
        actor: "system",
        action: "runtime.force_preempt_exclusive_lease.rollback",
        targetType: "runtime-lease",
        targetId: targetLeaseId,
        detail: `强制抢占回滚: leaseId=${targetLeaseId}, 原因: ${error}`,
        riskLevel: "high",
        workspaceId: targetLeaseSnapshot?.workspaceId ?? "",
      })
    })

    return result
  }

  /**
   * 手动 terminate 健康的 runtime 实例。
   *
   * 审批通过后才执行：调用 Provisioner.terminate 并回收该实例下所有活跃租约。
   *
   * @param runtimeId - 要终止的 runtime 实例 ID
   * @param requestedBy - 发起者标识
   * @returns RuntimeApprovalRequestResult（status=pending）
   */
  async manualTerminateRuntime(
    runtimeId: string,
    requestedBy: string,
  ): Promise<RuntimeApprovalRequestResult> {
    this.ensureApprovalPort("manualTerminateRuntime")

    // 收集当前状态快照供审计
    const activeLeaseIds = await this.leaseStore.listLeaseIdsByRuntime(runtimeId)
    const capabilityKey = this.capabilityMap.get(runtimeId) ?? "unknown"

    const payload: Record<string, unknown> = {
      runtimeId,
      capabilityKey,
      activeLeaseCount: activeLeaseIds.length,
      activeLeaseIds,
      isDraining: this.drainingInstances.has(runtimeId),
    }

    // 确定 workspaceId（从第一个活跃租约获取）
    let workspaceId = ""
    if (activeLeaseIds.length > 0) {
      const firstLease = await this.leaseStore.getLease(activeLeaseIds[0])
      workspaceId = firstLease?.workspaceId ?? ""
    }

    const approvalResult = await this.approvalPort!.requestApproval({
      operationType: "runtime.manual_terminate_healthy_runtime",
      workspaceId,
      requestedBy,
      payload,
    })

    const result: RuntimeApprovalRequestResult = {
      checkpointId: approvalResult.checkpointId,
      status: "pending",
      operationType: "runtime.manual_terminate_healthy_runtime",
      workspaceId,
      requestedBy,
      requestedAt: new Date().toISOString(),
    }

    this.pendingApprovals.set(approvalResult.checkpointId, result)

    // 快照用于补偿
    const activeLeaseIdsSnapshot = [...activeLeaseIds]

    this.approvalExecutors.set(approvalResult.checkpointId, async () => {
      try {
        // 1. 逐一回收该 runtime 下所有活跃租约
        for (const leaseId of activeLeaseIdsSnapshot) {
          await this.reclaimLease(leaseId)
        }

        // 2. 调用 Provisioner.terminate 终止实例
        await this.provisioner.terminate(runtimeId)

        // 3. 清理内部状态
        this.capabilityMap.delete(runtimeId)
        this.heartbeatMonitor.removeRecord(runtimeId)

        await this.auditLog.write({
          actor: requestedBy,
          action: "runtime.manual_terminate_healthy_runtime",
          targetType: "runtime-instance",
          targetId: runtimeId,
          detail: `手动终止健康实例: runtimeId=${runtimeId}, capability=${capabilityKey}, ` +
            `活跃租约数=${activeLeaseIdsSnapshot.length}`,
          riskLevel: "high",
          workspaceId,
        })

        return {
          success: true,
          operationType: "runtime.manual_terminate_healthy_runtime" as HighRiskOperationType,
          result: {
            runtimeId,
            capabilityKey,
            terminatedLeaseCount: activeLeaseIdsSnapshot.length,
          },
        }
      } catch (err) {
        const errorMsg = err instanceof Error ? err.message : String(err)
        return {
          success: false,
          operationType: "runtime.manual_terminate_healthy_runtime" as HighRiskOperationType,
          error: errorMsg,
        }
      }
    })

    this.approvalCompensators.set(approvalResult.checkpointId, async (error: string) => {
      // 终止失败——reclaimLease 内已做幂等处理，若 terminate 失败则实例可能仍在运行
      // 补偿重点是：生成 incident 通知运维，不尝试"恢复"租约（因为 reclaimLease 已变更状态）
      const incident: RuntimeIncident = {
        incidentId: `incident-terminate-failed-${runtimeId}-${Date.now()}`,
        runtimeId,
        workspaceId: "unknown", // runtime 可被多个 workspace 共享，补偿阶段无法精准定位
        type: "fallback_failed",
        status: "escalated",
        severity: "high",
        reason: `手动终止实例失败，已触发补偿: ${error}`,
        openedAt: new Date().toISOString(),
        version: RUNTIME_POOL_CONTRACT_VERSION,
      }
      this.incidents.push(incident)

      await this.auditLog.write({
        actor: "system",
        action: "runtime.manual_terminate_healthy_runtime.rollback",
        targetType: "runtime-instance",
        targetId: runtimeId,
        detail: `手动终止回滚: runtimeId=${runtimeId}, 原因: ${error}`,
        riskLevel: "high",
        workspaceId,
      })
    })

    return result
  }

  /**
   * 执行已通过审批的操作。
   *
   * 审批通过后由外部系统调用此方法，触发真正的底层操作。此方法：
   * 1. 在 pendingApprovals 中查找对应的审批请求
   * 2. 在 approvalExecutors 中查找对应的执行器
   * 3. 调用执行器执行底层操作
   * 4. 若执行失败，自动触发补偿器进行回滚
   * 5. 执行完成后清理注册表（执行器+补偿器，保留 pendingApprovals 供查询）
   *
   * @param checkpointId - 审批检查点 ID（由 approvalPort.requestApproval 返回）
   * @returns ApprovedActionExecutionResult
   */
  async executeGrantedAction(checkpointId: string): Promise<ApprovedActionExecutionResult> {
    const pendingRequest = this.pendingApprovals.get(checkpointId)
    if (!pendingRequest) {
      return {
        success: false,
        operationType: "runtime.cross_tenant_isolation_exception", // fallback，不会用到
        error: `审批检查点未找到: ${checkpointId}。可能已经执行过或已过期。`,
      }
    }

    const executor = this.approvalExecutors.get(checkpointId)
    if (!executor) {
      return {
        success: false,
        operationType: pendingRequest.operationType,
        error: `未注册执行器: ${checkpointId}`,
      }
    }

    console.log(
      `[RuntimePoolManager] executeGrantedAction: checkpointId=${checkpointId}, ` +
      `operationType=${pendingRequest.operationType}, requestedBy=${pendingRequest.requestedBy}`
    )

    try {
      const execResult = await executor()

      if (execResult.success) {
        console.log(
          `[RuntimePoolManager] executeGrantedAction 成功: checkpointId=${checkpointId}`
        )
      } else {
        console.error(
          `[RuntimePoolManager] executeGrantedAction 失败: checkpointId=${checkpointId}, ` +
          `error=${execResult.error}`
        )

        // 触发补偿
        const compensator = this.approvalCompensators.get(checkpointId)
        if (compensator) {
          try {
            await compensator(execResult.error ?? "未知错误")
            execResult.compensated = true
          } catch (compErr) {
            console.error(
              `[RuntimePoolManager] 补偿执行失败: checkpointId=${checkpointId}`,
              compErr instanceof Error ? compErr.message : String(compErr)
            )
            execResult.compensated = false
          }
        }
      }

      return execResult
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err)

      console.error(
        `[RuntimePoolManager] executeGrantedAction 异常: checkpointId=${checkpointId}, ` +
        `error=${errorMsg}`
      )

      // 触发补偿
      const compensator = this.approvalCompensators.get(checkpointId)
      if (compensator) {
        try {
          await compensator(errorMsg)
        } catch (compErr) {
          console.error(
            `[RuntimePoolManager] 补偿执行失败: checkpointId=${checkpointId}`,
            compErr instanceof Error ? compErr.message : String(compErr)
          )
        }
      }

      return {
        success: false,
        operationType: pendingRequest.operationType,
        error: errorMsg,
        compensated: !!compensator,
      }
    } finally {
      // 清理注册表（保留 pendingApprovals 供外部查询状态）
      this.approvalExecutors.delete(checkpointId)
      this.approvalCompensators.delete(checkpointId)
    }
  }

  /**
   * 查询待审批检查点（供外部审批系统查询状态）。
   *
   * @param checkpointId - 审批检查点 ID
   * @returns RuntimeApprovalRequestResult 或 undefined
   */
  getPendingApproval(checkpointId: string): RuntimeApprovalRequestResult | undefined {
    return this.pendingApprovals.get(checkpointId)
  }

  /**
   * 列出所有待审批的操作（供测试和管理界面使用）。
   *
   * @returns 所有 status=pending 的审批请求
   */
  listPendingApprovals(): RuntimeApprovalRequestResult[] {
    return Array.from(this.pendingApprovals.values())
  }

  /**
   * 校验 approvalPort 是否已注入。
   *
   * 四个高风险方法调用此 guard，若未注入 approvalPort 则直接抛出错误。
   */
  private ensureApprovalPort(methodName: string): void {
    if (!this.approvalPort) {
      throw new Error(
        `[RuntimePoolManager] ${methodName} 需要审批端口（RuntimeApprovalPort），` +
        `但当前 RuntimePoolManager 未注入 approvalPort。` +
        `请在构造 RuntimePoolManager 时通过 options.approvalPort 传入审批桥接实现。`
      )
    }
  }

  // ============================================================
  // M6 新增：租约恢复与孤儿检测
  // ============================================================

  /**
   * 进程重启后从持久化存储恢复活跃租约。
   *
   * 仅 PrismaLeaseStore 等持久化 Store 需要此逻辑；InMemoryLeaseStore 为空操作。
   *
   * 流程：
   * 1. 通过 Store 加载所有 status=granted 且未过期的租约
   * 2. 对每个租约，调用 Provisioner.healthCheck 检查对应进程是否存活
   * 3. 进程存活 → 保留租约（恢复 capabilityMap + 心跳记录）
   * 4. 进程不存在 → 标记租约为 expired + 生成 RuntimeIncident
   *
   * **孤儿检测依赖**：ProcessProvisioner.healthCheck 的准确性。
   * kill(pid, 0) 只能检测进程是否存在，不能检测进程是否响应。
   * 存在但无响应的僵尸进程可能被误判为健康——这是需要在 M9 生产化前
   * 通过 MCP-level ping 进一步加固的已知限制。
   *
   * @param provisioner - Runtime 实例供应器（用于 healthCheck）。
   *   必须传入真实的 RuntimeProvisioner 实现（如 ProcessProvisioner）。
   *   不应传入 MockProvisioner（后者对任意 runtimeId 都返回 true，
   *   会导致孤儿租约永不回收）。
   */
  async recoverOnStartup(provisioner: RuntimeProvisionerPort): Promise<void> {
    // 检测 Store 是否支持持久化恢复（鸭子类型）
    const storeAny = this.leaseStore as unknown as Record<string, unknown>
    if (typeof storeAny.loadActiveLeasesForRecovery !== "function") {
      // InMemoryLeaseStore：无持久化数据，跳过恢复
      return
    }

    const activeLeases: RuntimeLease[] =
      await (storeAny.loadActiveLeasesForRecovery as () => Promise<RuntimeLease[]>)()
    if (activeLeases.length === 0) {
      console.log("[RuntimePoolManager] recoverOnStartup: 无活跃租约需恢复")
      return
    }

    console.log(
      `[RuntimePoolManager] recoverOnStartup: 发现 ${activeLeases.length} 条待恢复租约，` +
      "开始孤儿检测..."
    )

    let recovered = 0
    let orphaned = 0

    for (const lease of activeLeases) {
      // 1. 健康检查
      let isAlive = false
      try {
        isAlive = await provisioner.healthCheck(lease.runtimeId)
      } catch {
        // healthCheck 异常视为不存活
        isAlive = false
      }

      if (isAlive) {
        // 2a. 进程存活 → 恢复 capabilityMap + 心跳记录（用于 Manager 内部查询）
        // 注意：此时 capabilityMap 中的 capabilityKey 可能不准确（因为
        // RuntimeLease 不直接携带它），但 PrismaLeaseStore 已通过 DB 列
        // 存储了 capabilityKey，hasActiveExclusiveLease/findActiveStickyLease
        // 走 DB 查询不需要此映射。
        this.heartbeatMonitor.recordHeartbeat({
          runtimeId: lease.runtimeId,
          workspaceId: lease.workspaceId,
          status: "healthy", // 初始恢复状态
          cpuPct: 0,
          memoryMb: 0,
          queueDepth: 0,
          activeSessionCount: 0,
          lastProgressAt: new Date().toISOString(),
          incidentOpen: false,
          version: lease.version,
        })
        recovered++
        console.log(
          `[RuntimePoolManager] recoverOnStartup: 恢复租约 ${lease.leaseId} ` +
          `(runtimeId=${lease.runtimeId}) - 进程存活 `
        )
      } else {
        // 2b. 进程不存在 → 标记为 expired + 生成 incident
        await this.leaseStore.updateLeaseStatus(
          lease.leaseId,
          "expired",
          "orphan-detected: 进程已不存在（宿主重启或子进程崩溃）"
        )
        // 也回收同 runtime 的其他租约
        if (typeof storeAny.bulkUpdateStatusByRuntime === "function") {
          await (
            storeAny.bulkUpdateStatusByRuntime as (
              runtimeId: string, status: string, reason: string
            ) => Promise<void>
          )(lease.runtimeId, "expired", "orphan-detected: 进程已不存在")
        }

        // 生成 incident
        const incident: RuntimeIncident = {
          incidentId: `incident-orphan-${lease.runtimeId}-${Date.now()}`,
          runtimeId: lease.runtimeId,
          workspaceId: lease.workspaceId,
          type: "heartbeat_timeout",
          status: "escalated",
          severity: "medium",
          reason: `孤儿租约检测: runtime ${lease.runtimeId} 在进程重启后不可达，` +
            `关联租约 ${lease.leaseId} 已标记为 expired (workspace: ${lease.workspaceId})`,
          openedAt: new Date().toISOString(),
          version: RUNTIME_POOL_CONTRACT_VERSION,
        }
        this.incidents.push(incident)

        // 若 Store 支持持久化 incident
        if (typeof storeAny.saveIncident === "function") {
          try {
            await (storeAny.saveIncident as (i: RuntimeIncident) => Promise<void>)(incident)
          } catch (err) {
            console.error(
              `[RuntimePoolManager] recoverOnStartup: 持久化 incident 失败:`,
              err instanceof Error ? err.message : String(err)
            )
          }
        }

        orphaned++
        console.warn(
          `[RuntimePoolManager] recoverOnStartup: 孤儿租约 ${lease.leaseId} ` +
          `(runtimeId=${lease.runtimeId}) - 进程已不存在，标记为 expired`
        )
      }
    }

    console.log(
      `[RuntimePoolManager] recoverOnStartup 完成: ` +
      `恢复 ${recovered}/${activeLeases.length}, 孤儿 ${orphaned}/${activeLeases.length}`
    )

    // 审计日志
    await this.auditLog.write({
      actor: "system",
      action: "runtime.pool.recovery.completed",
      targetType: "runtime-pool",
      targetId: "startup",
      detail: `租约恢复完成: 总计 ${activeLeases.length}, 恢复 ${recovered}, 孤儿 ${orphaned}`,
      riskLevel: orphaned > 0 ? "medium" : "low",
      workspaceId: "", // 跨 workspace 事件
    })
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
      workspaceId: "unknown", // 简化：心跳超时场景无法精准定位 workspaceId（可能跨 workspace）
      type: "heartbeat_timeout",
      status: "open",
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
   *
   * M6 更新：优先使用 Store 的 hasActiveExclusiveLease（PrismaLeaseStore
   * 在 DB 层过滤 capabilityKey，InMemoryLeaseStore 通过内部元数据过滤）。
   * 保留 fallback 到 capabilityMap 的路径以兼容未存储 capabilityKey 的旧租约。
   */
  private async hasActiveExclusiveForCapability(
    workspaceId: string,
    capabilityKey: string
  ): Promise<boolean> {
    // 优先走 Store 层（PrismaLeaseStore 有 capabilityKey DB 列）
    const storeResult = await this.leaseStore.hasActiveExclusiveLease(workspaceId, capabilityKey)
    if (storeResult) return true

    // Fallback：兼容 capabilityMap（InMemoryLeaseStore 的旧路径，或
    // 恢复后的租约 capabilityMap 未重建）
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
   *
   * M6 更新：优先使用 Store 的 findActiveStickyLease（PrismaLeaseStore
   * 在 DB 层过滤，InMemoryLeaseStore 通过内部元数据过滤）。
   * 保留 fallback 到 capabilityMap 的路径。
   */
  private async findReusableStickyLease(
    workspaceId: string,
    capabilityKey: string
  ): Promise<RuntimeLease | undefined> {
    // 优先走 Store 层
    const storeResult = await this.leaseStore.findActiveStickyLease(workspaceId, capabilityKey)
    if (storeResult) return storeResult

    // Fallback：兼容 capabilityMap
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
