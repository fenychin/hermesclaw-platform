/**
 * PrismaLeaseStore vs InMemoryLeaseStore 性能基准测试
 *
 * 对比两种实现在 createLease、listActiveLeasesByWorkspace 操作上的耗时差异。
 *
 * 运行方式（需要 PostgreSQL 连接）：
 *   pnpm test -- apps/web/src/lib/server/__tests__/prisma-lease-store-benchmark.test.ts
 *
 * 预期结果：
 * - InMemoryLeaseStore: ~0.01-0.05ms（纯内存 Map 操作）
 * - PrismaLeaseStore: ~1-5ms（网络往返 PostgreSQL）
 * - 比值：Prisma 比内存慢约 20-500x，但对于 createLease 的热路径（每秒数次）是可接受的
 *
 * 如果比值超过 1000x 或单次操作超过 50ms，需要在报告中评估引入本地缓存层。
 *
 * @module apps/web
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { InMemoryLeaseStore } from "@orrix/agent-os/runtime-pool"
import { PrismaLeaseStore } from "../prisma-lease-store"
import { RUNTIME_POOL_CONTRACT_VERSION } from "@orrix/agent-os/event-contracts"
import type { RuntimeLease } from "@orrix/agent-os/event-contracts"
import { prisma } from "@/lib/prisma"

// ============================================================
// 测试辅助
// ============================================================

function makeLease(overrides: Partial<RuntimeLease> = {}): RuntimeLease {
  const ts = Date.now()
  const id = Math.random().toString(36).slice(2, 8)
  return {
    leaseId: `bench-lease-${ts}-${id}`,
    runtimeId: "bench-rt-1",
    workspaceId: "bench-ws",
    leaseMode: "exclusive",
    grantedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    providerVersion: "1.0.0",
    status: "granted",
    version: RUNTIME_POOL_CONTRACT_VERSION,
    ...overrides,
  }
}

/** 高精度计时器（毫秒）。 */
function nowMs(): number {
  return performance.now()
}

// ============================================================
// 基准测试
// ============================================================

describe("LeaseStore 性能基准对比", () => {
  let memStore: InMemoryLeaseStore
  let dbStore: PrismaLeaseStore
  let dbAvailable: boolean

  beforeEach(async () => {
    memStore = new InMemoryLeaseStore()
    dbStore = new PrismaLeaseStore({ prisma })

    // 检测 DB 可用性
    try {
      await prisma.$queryRaw`SELECT 1`
      dbAvailable = true
    } catch {
      dbAvailable = false
      console.warn("⚠️  PostgreSQL 不可用，跳过 Prisma 基准测试")
    }

    // 清理遗留基准数据
    if (dbAvailable) {
      await prisma.runtimeLease.deleteMany({
        where: { workspaceId: "bench-ws" },
      })
    }
  })

  afterEach(() => {
    memStore.clear()
  })

  // ==========================================================
  // createLease 基准
  // ==========================================================

  describe("createLease (saveLease) 基准", () => {
    it("InMemoryLeaseStore: saveLease 单次耗时", async () => {
      const lease = makeLease()
      const start = nowMs()
      await memStore.saveLease(lease, "bench-cap")
      const elapsed = nowMs() - start
      console.log(`  [InMemory] saveLease: ${elapsed.toFixed(3)}ms`)
      expect(elapsed).toBeLessThan(10) // 内存操作应 < 10ms
    })

    it("InMemoryLeaseStore: saveLease 100 次总耗时", async () => {
      const start = nowMs()
      for (let i = 0; i < 100; i++) {
        await memStore.saveLease(makeLease(), "bench-cap")
      }
      const elapsed = nowMs() - start
      const avg = elapsed / 100
      console.log(`  [InMemory] saveLease ×100: total=${elapsed.toFixed(1)}ms, avg=${avg.toFixed(3)}ms`)
      expect(avg).toBeLessThan(1) // 每次 < 1ms
    })

    it("PrismaLeaseStore: saveLease 单次耗时", async () => {
      if (!dbAvailable) return
      const lease = makeLease()
      const start = nowMs()
      await dbStore.saveLease(lease, "bench-cap")
      const elapsed = nowMs() - start
      console.log(`  [Prisma] saveLease: ${elapsed.toFixed(1)}ms`)
      // Prisma 写操作通常在 1-10ms 范围内
      expect(elapsed).toBeLessThan(100)
    })

    it("PrismaLeaseStore: saveLease 10 次总耗时", async () => {
      if (!dbAvailable) return
      const start = nowMs()
      for (let i = 0; i < 10; i++) {
        await dbStore.saveLease(makeLease(), "bench-cap")
      }
      const elapsed = nowMs() - start
      const avg = elapsed / 10
      console.log(`  [Prisma] saveLease ×10: total=${elapsed.toFixed(1)}ms, avg=${avg.toFixed(1)}ms`)
      // 每次 < 50ms（包含网络往返）
      expect(avg).toBeLessThan(50)
    })

    it("性能对比报告：InMemory vs Prisma", async () => {
      // 内存基准
      const memStart = nowMs()
      for (let i = 0; i < 100; i++) {
        await memStore.saveLease(makeLease(), "bench-cap")
      }
      const memTotal = nowMs() - memStart
      const memAvg = memTotal / 100

      console.log("")
      console.log("  ====== 性能对比报告 ======")
      console.log(`  InMemory ×100: total=${memTotal.toFixed(1)}ms, avg=${memAvg.toFixed(3)}ms`)

      if (dbAvailable) {
        const dbStart = nowMs()
        for (let i = 0; i < 10; i++) {
          await dbStore.saveLease(makeLease(), "bench-cap")
        }
        const dbTotal = nowMs() - dbStart
        const dbAvg = dbTotal / 10
        const ratio = dbAvg / Math.max(memAvg, 0.001)

        console.log(`  Prisma ×10:    total=${dbTotal.toFixed(1)}ms, avg=${dbAvg.toFixed(1)}ms`)
        console.log(`  比值 (Prisma/InMemory): ${ratio.toFixed(0)}x`)
        console.log("  ==========================")

        // 结论：如果比值超过 1000x，建议引入缓存层
        if (ratio > 1000) {
          console.warn("  ⚠️  建议 M7+ 引入本地缓存层（Map + TTL）")
        } else {
          console.log("  ✅ 比值在可接受范围内，无需缓存")
        }
      } else {
        console.log(`  Prisma: (unavailable — PostgreSQL 未连接)`)
        console.log("  ==========================")
      }
    })
  })

  // ==========================================================
  // listActiveLeases 基准
  // ==========================================================

  describe("listActiveLeasesByWorkspace 基准", () => {
    it("InMemoryLeaseStore: listActiveLeasesByWorkspace 100 条", async () => {
      for (let i = 0; i < 100; i++) {
        await memStore.saveLease(makeLease(), "bench-cap")
      }
      const start = nowMs()
      const result = await memStore.listActiveLeasesByWorkspace("bench-ws")
      const elapsed = nowMs() - start
      console.log(`  [InMemory] listActiveLeasesByWorkspace (100条): ${elapsed.toFixed(3)}ms, count=${result.length}`)
      expect(elapsed).toBeLessThan(5)
    })

    it("PrismaLeaseStore: listActiveLeasesByWorkspace", async () => {
      if (!dbAvailable) return
      // 先插入 10 条
      for (let i = 0; i < 10; i++) {
        const lease = makeLease({ leaseId: `bench-lease-list-${i}-${Date.now()}` })
        await dbStore.saveLease(lease, "bench-cap")
      }
      const start = nowMs()
      const result = await dbStore.listActiveLeasesByWorkspace("bench-ws")
      const elapsed = nowMs() - start
      console.log(`  [Prisma] listActiveLeasesByWorkspace (workspaceId索引): ${elapsed.toFixed(1)}ms, count=${result.length}`)
      expect(elapsed).toBeLessThan(30)
    })
  })

  // ==========================================================
  // cleanup
  // ==========================================================

  describe("cleanup", () => {
    it("清理基准数据", async () => {
      if (!dbAvailable) return
      const deleted = await prisma.runtimeLease.deleteMany({
        where: { workspaceId: "bench-ws" },
      })
      console.log(`  已清理 ${deleted.count} 条基准测试数据`)
    })
  })
})
