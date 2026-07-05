/**
 * InMemoryLeaseStore —— LeaseStorePort 内存态实现
 *
 * 基于 Map 的租约持久化模拟，用于 M2 MVP 阶段测试。所有数据仅在进程内存中，
 * 进程重启后丢失。接口签名与 LeaseStorePort 完全对齐，M6 替换为 Prisma 实现
 * 时调用方无需修改。
 *
 * 线程安全说明（MVP 阶段）：
 * - JavaScript 单线程事件循环模型天然避免了多线程竞态
 * - 本阶段使用简单的 async 函数操作同步 Map，不涉及分布式一致性
 * - M9 生产化时，所有 Map 操作需替换为 Prisma 事务 + 行级锁或 Redis 分布式锁
 *
 * M6 更新：saveLease 接受可选 capabilityKey 参数（仅存储为元数据），
 * hasActiveExclusiveLease / findActiveStickyLease 现在利用该元数据进行
 * capability 级别过滤，对齐 PrismaLeaseStore 的 DB 查询行为。
 *
 * @module hermes-runtime-pool
 */

import type { RuntimeLease } from "@hermesclaw/event-contracts"
import type { LeaseStorePort, LeaseFilter } from "./ports"

// ============================================================
// 内部类型
// ============================================================

/** 租约 + capabilityKey 元数据（InMemoryLeaseStore 内部使用）。 */
interface LeaseRecord {
  lease: RuntimeLease
  capabilityKey?: string
}

// ============================================================
// 实现
// ============================================================

/**
 * InMemoryLeaseStore —— 租约存储的内存态实现。
 *
 * 将所有租约数据存储在进程内存的 Map 中。提供完整的 LeaseStorePort 接口实现，
 * 支持按 workspaceId、runtimeId、capabilityKey、status 等条件过滤查询。
 */
export class InMemoryLeaseStore implements LeaseStorePort {
  /** 租约主存储：leaseId → LeaseRecord */
  private readonly records = new Map<string, LeaseRecord>()

  async saveLease(lease: RuntimeLease, capabilityKey?: string): Promise<void> {
    this.records.set(lease.leaseId, { lease: { ...lease }, capabilityKey })
  }

  async getLease(leaseId: string): Promise<RuntimeLease | undefined> {
    const record = this.records.get(leaseId)
    return record ? { ...record.lease } : undefined
  }

  async listActiveLeases(filter: LeaseFilter): Promise<RuntimeLease[]> {
    const results: RuntimeLease[] = []
    for (const { lease, capabilityKey } of this.records.values()) {
      // 只返回未被回收的租约
      if (lease.status !== "granted" && lease.status !== "queued") {
        continue
      }
      if (filter.workspaceId && lease.workspaceId !== filter.workspaceId) continue
      if (filter.runtimeId && lease.runtimeId !== filter.runtimeId) continue
      if (filter.capabilityKey && capabilityKey !== filter.capabilityKey) continue
      if (filter.status && lease.status !== filter.status) continue
      results.push({ ...lease })
    }
    return results
  }

  async listActiveLeasesByWorkspace(workspaceId: string): Promise<RuntimeLease[]> {
    return this.listActiveLeases({ workspaceId })
  }

  async updateLeaseStatus(leaseId: string, status: string, reason?: string): Promise<void> {
    const record = this.records.get(leaseId)
    if (!record) return // 静默忽略
    record.lease = { ...record.lease, status: status as RuntimeLease["status"], reason }
  }

  async deleteLease(leaseId: string): Promise<void> {
    this.records.delete(leaseId)
  }

  async hasActiveExclusiveLease(workspaceId: string, capabilityKey: string): Promise<boolean> {
    for (const { lease, capabilityKey: cap } of this.records.values()) {
      if (
        lease.workspaceId === workspaceId &&
        lease.leaseMode === "exclusive" &&
        lease.status === "granted" &&
        cap === capabilityKey
      ) {
        return true
      }
    }
    return false
  }

  async findActiveStickyLease(workspaceId: string, capabilityKey: string): Promise<RuntimeLease | undefined> {
    const now = new Date()
    for (const { lease, capabilityKey: cap } of this.records.values()) {
      if (
        lease.workspaceId === workspaceId &&
        lease.leaseMode === "sticky" &&
        lease.status === "granted" &&
        cap === capabilityKey &&
        new Date(lease.expiresAt).getTime() > now.getTime()
      ) {
        return { ...lease }
      }
    }
    return undefined
  }

  async listLeaseIdsByRuntime(runtimeId: string): Promise<string[]> {
    const ids: string[] = []
    for (const { lease } of this.records.values()) {
      if (lease.runtimeId === runtimeId && lease.status === "granted") {
        ids.push(lease.leaseId)
      }
    }
    return ids
  }

  // ============================================================
  // 测试辅助方法（非接口方法）
  // ============================================================

  /** 返回所有租约（含已过期），仅供测试断言使用。 */
  getAllLeases(): RuntimeLease[] {
    return Array.from(this.records.values()).map((r) => ({ ...r.lease }))
  }

  /** 清空所有数据。 */
  clear(): void {
    this.records.clear()
  }
}
