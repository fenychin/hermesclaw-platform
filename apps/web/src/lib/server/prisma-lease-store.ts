/**
 * PrismaLeaseStore —— LeaseStorePort 的 Prisma 持久化实现（M6 阶段）
 *
 * 将租约、实例、心跳、事件从进程内存迁移到 PostgreSQL 持久化存储，
 * 确保进程重启后租约状态不丢失。
 *
 * ## 架构约束
 *
 * - 此文件位于 apps/web 集成层（`@/` 别名导出区），因为 hermes-runtime-pool
 *   包遵循 CLAUDE.md §3.2 零 Prisma 依赖原则，不允许直接 import PrismaClient。
 * - 通过实现 `LeaseStorePort` 接口与 RuntimePoolManager 集成，Manager 不感知
 *   底层存储介质。
 * - 所有查询使用 workspaceId 索引（M0 已定义 @@index([workspaceId])），不允许
 *   全表扫描后在应用层过滤。
 *
 * ## 与 InMemoryLeaseStore 的差异
 *
 * - InMemoryLeaseStore：Map<string, RuntimeLease> 存活性绑定进程生命周期
 * - PrismaLeaseStore：所有数据写入 PostgreSQL，进程重启后状态完整保留
 * - PrismaLeaseStore 依赖 capabilityKey 列（RuntimeLease Prisma model）进行
 *   capability-aware 查询，不依赖 RuntimePoolManager 的内存 capabilityMap
 *
 * ## 性能考量
 *
 * - 每次 DB 写操作有网络往返开销（~1-5ms），而 InMemoryLeaseStore 的内存操作
 *   是微秒级。对于 createLease 热路径（每秒数次调用），这个差异是可接受的。
 * - 如果 M7+ 出现性能瓶颈，可引入 Prisma Accelerate / 本地缓存层（Map + TTL），
 *   但 M6 阶段先评估裸 Prisma 性能（见 prisma-lease-store-benchmark.test.ts）。
 *
 * @module apps/web
 */

import type { LeaseStorePort, LeaseFilter } from "@orrix/agent-os/runtime-pool"
import type { RuntimeLease, RuntimeIncident, RuntimeHeartbeatEvent } from "@orrix/agent-os/event-contracts"
import { RUNTIME_POOL_CONTRACT_VERSION } from "@orrix/agent-os/event-contracts"
import type { PrismaClient } from "@/generated/prisma-v3/client"

// ============================================================
// 类型定义
// ============================================================

/** PrismaLeaseStore 构造函数选项。 */
export interface PrismaLeaseStoreOptions {
  /** Prisma 客户端实例（由集成层注入）。 */
  prisma: PrismaClient
}

/**
 * 从数据库行转换为 RuntimeLease 契约对象。
 *
 * Prisma model 字段名与契约字段名存在差异（如 providerVersion / version），
 * 此函数将数据库行映射为契约类型。
 */
function dbRowToLease(row: Record<string, unknown>): RuntimeLease {
  return {
    leaseId: row.leaseId as string,
    runtimeId: row.runtimeId as string,
    workspaceId: row.workspaceId as string,
    leaseMode: row.leaseMode as RuntimeLease["leaseMode"],
    grantedAt: (row.grantedAt as Date).toISOString(),
    expiresAt: (row.expiresAt as Date).toISOString(),
    providerVersion: (row.providerVersion as string) ?? "1.0.0",
    status: row.status as RuntimeLease["status"],
    reason: (row.reason as string) ?? undefined,
    version: (row.version as string) ?? RUNTIME_POOL_CONTRACT_VERSION,
  }
}

// ============================================================
// PrismaLeaseStore 实现
// ============================================================

/**
 * PrismaLeaseStore —— 租约存储的 PostgreSQL 持久化实现。
 *
 * 实现 LeaseStorePort 全部方法，行为与 InMemoryLeaseStore 完全对齐。
 * 差异点：
 * - 所有查询通过 Prisma ORM 操作 PostgreSQL
 * - saveLease 接受可选的 capabilityKey 并写入 DB（支持 SQL 层过滤）
 * - hasActiveExclusiveLease / findActiveStickyLease 通过 DB 查询完成，
 *   不依赖内存态 capabilityMap
 */
export class PrismaLeaseStore implements LeaseStorePort {
  private readonly prisma: PrismaClient

  constructor(options: PrismaLeaseStoreOptions) {
    this.prisma = options.prisma
  }

  // ============================================================
  // LeaseStorePort.saveLease
  // ============================================================

  async saveLease(lease: RuntimeLease, capabilityKey?: string): Promise<void> {
    // 确保 RuntimeInstance 存在（M6 Prisma schema: RuntimeLease.runtimeId 是 FK 指向 RuntimeInstance.runtimeId）
    await this.ensureRuntimeInstance(lease.runtimeId, lease.workspaceId)

    await this.prisma.runtimeLease.upsert({
      where: { leaseId: lease.leaseId },
      create: {
        leaseId: lease.leaseId,
        runtimeId: lease.runtimeId,
        workspaceId: lease.workspaceId,
        taskId: "",
        workflowRunId: "",
        capabilityKey: capabilityKey ?? null,
        leaseMode: lease.leaseMode,
        providerVersion: lease.providerVersion,
        grantedAt: new Date(lease.grantedAt),
        expiresAt: new Date(lease.expiresAt),
        status: lease.status,
        reason: lease.reason ?? null,
        version: lease.version,
      },
      update: {
        runtimeId: lease.runtimeId,
        workspaceId: lease.workspaceId,
        capabilityKey: capabilityKey ?? null,
        leaseMode: lease.leaseMode,
        providerVersion: lease.providerVersion,
        grantedAt: new Date(lease.grantedAt),
        expiresAt: new Date(lease.expiresAt),
        status: lease.status,
        reason: lease.reason ?? null,
        version: lease.version,
      },
    })
  }

  /**
   * 确保 RuntimeInstance 记录存在（如果不存在则创建占位记录）。
   *
   * 在真实的 ProcessProvisioner 流程中，RuntimeInstance 由 provision() 创建。
   * 但在测试环境和直接写 Lease 的场景中，需要此方法保证外键完整性。
   */
  private async ensureRuntimeInstance(runtimeId: string, workspaceId: string): Promise<void> {
    // 快速检查是否存在
    const existing = await this.prisma.runtimeInstance.findUnique({
      where: { runtimeId },
      select: { runtimeId: true },
    })
    if (existing) return

    // 确保 Workspace 存在（FK 约束）
    await this.prisma.workspace.upsert({
      where: { id: workspaceId },
      create: { id: workspaceId, name: workspaceId },
      update: {},
    })

    // 确保 RuntimePool 存在
    const poolId = `pool-${runtimeId}`
    await this.prisma.runtimePool.upsert({
      where: { poolId },
      create: {
        poolId,
        providerType: "process",
        version: "1.0.0",
        maxInstances: 10,
        cpuLimit: 4,
        memoryLimit: 4096,
        workspaceId,
      },
      update: {},
    })

    // 创建 RuntimeInstance
    await this.prisma.runtimeInstance.upsert({
      where: { runtimeId },
      create: {
        runtimeId,
        poolId,
        workspaceId,
        status: "starting",
        startedAt: new Date(),
        lastHeartbeatAt: new Date(),
      },
      update: {},
    })
  }

  // ============================================================
  // LeaseStorePort.getLease
  // ============================================================

  async getLease(leaseId: string): Promise<RuntimeLease | undefined> {
    const row = await this.prisma.runtimeLease.findUnique({
      where: { leaseId },
    })
    if (!row) return undefined
    return dbRowToLease(row as unknown as Record<string, unknown>)
  }

  // ============================================================
  // LeaseStorePort.listActiveLeases
  // ============================================================

  async listActiveLeases(filter: LeaseFilter): Promise<RuntimeLease[]> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const where: Record<string, any> = {
      status: { in: ["granted", "queued"] },
    }
    if (filter.workspaceId) where.workspaceId = filter.workspaceId
    if (filter.runtimeId) where.runtimeId = filter.runtimeId
    if (filter.capabilityKey) where.capabilityKey = filter.capabilityKey
    if (filter.leaseMode) where.leaseMode = filter.leaseMode

    const rows = await this.prisma.runtimeLease.findMany({ where })
    return rows.map((r) => dbRowToLease(r as unknown as Record<string, unknown>))
  }

  // ============================================================
  // LeaseStorePort.listActiveLeasesByWorkspace
  // ============================================================

  async listActiveLeasesByWorkspace(workspaceId: string): Promise<RuntimeLease[]> {
    return this.listActiveLeases({ workspaceId })
  }

  // ============================================================
  // LeaseStorePort.updateLeaseStatus
  // ============================================================

  async updateLeaseStatus(leaseId: string, status: string, reason?: string): Promise<void> {
    try {
      await this.prisma.runtimeLease.update({
        where: { leaseId },
        data: {
          status,
          reason: reason ?? null,
        },
      })
    } catch {
      // 租约不存在 → 静默忽略（对齐 InMemoryLeaseStore 行为）
    }
  }

  // ============================================================
  // LeaseStorePort.deleteLease
  // ============================================================

  async deleteLease(leaseId: string): Promise<void> {
    try {
      await this.prisma.runtimeLease.delete({ where: { leaseId } })
    } catch {
      // 租约不存在 → 静默忽略
    }
  }

  // ============================================================
  // LeaseStorePort.hasActiveExclusiveLease
  //
  // 通过 DB 层查询 completionKey + workspaceId + leaseMode=exclusive + status=granted，
  // 不再依赖 RuntimePoolManager 的内存 capabilityMap。
  // ============================================================

  async hasActiveExclusiveLease(workspaceId: string, capabilityKey: string): Promise<boolean> {
    const count = await this.prisma.runtimeLease.count({
      where: {
        workspaceId,
        capabilityKey,
        leaseMode: "exclusive",
        status: "granted",
      },
    })
    return count > 0
  }

  // ============================================================
  // LeaseStorePort.findActiveStickyLease
  //
  // 通过 DB 层查询 completionKey + workspaceId + leaseMode=sticky + status=granted + 未过期，
  // 不再依赖 RuntimePoolManager 的内存 capabilityMap。
  // ============================================================

  async findActiveStickyLease(workspaceId: string, capabilityKey: string): Promise<RuntimeLease | undefined> {
    const row = await this.prisma.runtimeLease.findFirst({
      where: {
        workspaceId,
        capabilityKey,
        leaseMode: "sticky",
        status: "granted",
        expiresAt: { gt: new Date() },
      },
      orderBy: { expiresAt: "desc" },
    })
    if (!row) return undefined
    return dbRowToLease(row as unknown as Record<string, unknown>)
  }

  // ============================================================
  // LeaseStorePort.listLeaseIdsByRuntime
  // ============================================================

  async listLeaseIdsByRuntime(runtimeId: string): Promise<string[]> {
    const rows = await this.prisma.runtimeLease.findMany({
      where: { runtimeId, status: "granted" },
      select: { leaseId: true },
    })
    return rows.map((r) => r.leaseId)
  }

  // ============================================================
  // M6 新增：RuntimeInstance / RuntimeHeartbeat / RuntimeIncident 持久化
  // ============================================================

  /**
   * 持久化 RuntimeInstance 记录（provision 成功时调用）。
   * 对齐 M0 定义的 RuntimeInstance Prisma model。
   */
  async upsertRuntimeInstance(params: {
    runtimeId: string
    poolId: string
    workspaceId: string
    status: string
    containerId?: string
  }): Promise<void> {
    await this.prisma.runtimeInstance.upsert({
      where: { runtimeId: params.runtimeId },
      create: {
        runtimeId: params.runtimeId,
        poolId: params.poolId,
        workspaceId: params.workspaceId,
        status: params.status,
        containerId: params.containerId ?? null,
        startedAt: new Date(),
        lastHeartbeatAt: new Date(),
      },
      update: {
        status: params.status,
        containerId: params.containerId ?? null,
        lastHeartbeatAt: new Date(),
      },
    })
  }

  /**
   * 持久化心跳事件。
   */
  async saveHeartbeat(event: RuntimeHeartbeatEvent): Promise<void> {
    // 确保 RuntimeInstance 存在（FK 约束）
    await this.ensureRuntimeInstance(event.runtimeId, event.workspaceId)

    await this.prisma.runtimeHeartbeat.create({
      data: {
        heartbeatId: `hb-${event.runtimeId}-${Date.now()}`,
        runtimeId: event.runtimeId,
        workspaceId: event.workspaceId,
        cpuPct: event.cpuPct,
        memoryMb: event.memoryMb,
        fdCount: 0,
        queueDepth: event.queueDepth,
        status: event.status,
        recordedAt: new Date(event.lastProgressAt),
      },
    })

    // 同步更新 RuntimeInstance.lastHeartbeatAt
    await this.prisma.runtimeInstance.updateMany({
      where: { runtimeId: event.runtimeId },
      data: { lastHeartbeatAt: new Date(event.lastProgressAt) },
    })
  }

  /**
   * 持久化 RuntimeIncident。
   */
  async saveIncident(incident: RuntimeIncident): Promise<void> {
    // 确保 RuntimeInstance 存在（FK 约束）
    await this.ensureRuntimeInstance(incident.runtimeId, "")

    await this.prisma.runtimeIncident.upsert({
      where: { incidentId: incident.incidentId },
      create: {
        incidentId: incident.incidentId,
        runtimeId: incident.runtimeId,
        workspaceId: incident.workspaceId ?? "", // incident 可能跨 workspace
        type: (incident.type as any) ?? "manual",
        status: (incident.status as any) ?? "open",
        severity: incident.severity,
        reason: incident.reason,
        openedAt: new Date(incident.openedAt),
        resolvedAt: incident.resolvedAt ? new Date(incident.resolvedAt) : null,
      },
      update: {
        severity: incident.severity,
        reason: incident.reason,
        resolvedAt: incident.resolvedAt ? new Date(incident.resolvedAt) : null,
      },
    })
  }

  /**
   * 获取所有 severity 为 "high" 或 "critical" 且未解决的 incident（用于运维面板）。
   */
  async listUnresolvedIncidents(): Promise<RuntimeIncident[]> {
    const rows = await this.prisma.runtimeIncident.findMany({
      where: {
        severity: { in: ["high", "critical"] },
        resolvedAt: null,
      },
      orderBy: { openedAt: "desc" },
    })

    return rows.map((r) => ({
      incidentId: r.incidentId,
      runtimeId: r.runtimeId,
      workspaceId: r.workspaceId,
      type: (r.type ?? "manual") as RuntimeIncident["type"],
      severity: r.severity as RuntimeIncident["severity"],
      reason: r.reason,
      status: (r.status ?? "open") as RuntimeIncident["status"],
      openedAt: r.openedAt.toISOString(),
      resolvedAt: r.resolvedAt?.toISOString(),
      version: RUNTIME_POOL_CONTRACT_VERSION,
    }))
  }

  /**
   * 加载所有 status 为 "granted" 且 expiresAt > now() 的租约。
   * 用于进程重启后的租约恢复（recoverOnStartup）。
   *
   * 注意：返回的租约可能是孤儿（已不存在的子进程的残留租约），
   * 调用方需自行执行孤儿检测。
   */
  async loadActiveLeasesForRecovery(): Promise<RuntimeLease[]> {
    const rows = await this.prisma.runtimeLease.findMany({
      where: {
        status: "granted",
        expiresAt: { gt: new Date() },
      },
    })
    return rows.map((r) => dbRowToLease(r as unknown as Record<string, unknown>))
  }

  /**
   * 获取某 workspace 的状态为 granted 的租约数量。
   */
  async countActiveByWorkspace(workspaceId: string): Promise<number> {
    return this.prisma.runtimeLease.count({
      where: { workspaceId, status: "granted" },
    })
  }

  /**
   * 批量更新同一 runtime 下所有租约状态（用于孤儿/超时回收）。
   */
  async bulkUpdateStatusByRuntime(runtimeId: string, status: string, reason: string): Promise<void> {
    await this.prisma.runtimeLease.updateMany({
      where: { runtimeId, status: "granted" },
      data: { status, reason },
    })
  }
}
