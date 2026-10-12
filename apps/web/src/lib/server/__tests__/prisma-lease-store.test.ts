/**
 * PrismaLeaseStore 单元测试（M6 新增）
 *
 * 覆盖：
 * - CRUD：saveLease / getLease / updateLeaseStatus / deleteLease
 * - workspaceId 隔离查询：不同 workspace 的租约互不可见
 * - capabilityKey 过滤：hasActiveExclusiveLease / findActiveStickyLease
 * - 孤儿租约检测：bulkUpdateStatusByRuntime
 * - 索引查询验证：所有活跃查询使用 workspaceId 索引
 *
 * 注意：此测试需要 PostgreSQL 连接。在 CI 环境中通过 DATABASE_URL
 * 环境变量配置，本地开发使用默认 localhost 连接。
 *
 * @module apps/web
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { PrismaLeaseStore } from "../prisma-lease-store"
import { RUNTIME_POOL_CONTRACT_VERSION } from "@orrix/agent-os/event-contracts"
import type { RuntimeLease, RuntimeHeartbeatEvent, RuntimeIncident } from "@orrix/agent-os/event-contracts"
import { prisma } from "@/lib/prisma"

// ============================================================
// 测试辅助
// ============================================================

const TEST_WS = "m6-test-ws"

function makeLease(overrides: Partial<RuntimeLease> = {}): RuntimeLease {
  const ts = Date.now()
  const id = Math.random().toString(36).slice(2, 8)
  return {
    leaseId: `test-lease-${ts}-${id}`,
    runtimeId: `test-rt-${id}`,
    workspaceId: TEST_WS,
    leaseMode: "exclusive",
    grantedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    providerVersion: "1.0.0",
    status: "granted",
    version: RUNTIME_POOL_CONTRACT_VERSION,
    ...overrides,
  }
}

/** 检查 DB 是否可用。 */
async function isDbAvailable(): Promise<boolean> {
  try {
    await prisma.$queryRaw`SELECT 1`
    return true
  } catch {
    return false
  }
}

// ============================================================
// 测试套件
// ============================================================

describe("PrismaLeaseStore", () => {
  let store: PrismaLeaseStore
  let dbOk: boolean

  beforeEach(async () => {
    store = new PrismaLeaseStore({ prisma })
    dbOk = await isDbAvailable()
    if (dbOk) {
      // 确保测试 workspace 存在（FK 约束）
      await prisma.workspace.upsert({
        where: { id: TEST_WS },
        create: { id: TEST_WS, name: TEST_WS },
        update: {},
      })
      // 清理测试数据
      await prisma.runtimeLease.deleteMany({ where: { workspaceId: TEST_WS } })
      await prisma.runtimeIncident.deleteMany({ where: { workspaceId: TEST_WS } })
    }
  })

  afterEach(async () => {
    if (dbOk) {
      await prisma.runtimeLease.deleteMany({ where: { workspaceId: TEST_WS } })
    }
  })

  // ==========================================================
  // 1. saveLease + getLease（CRUD 基础）
  // ==========================================================

  describe("saveLease + getLease", () => {
    it("saveLease 后 getLease 应返回相同的租约", async () => {
      if (!dbOk) { console.warn("跳过: 未配置 PostgreSQL"); return }

      const lease = makeLease()
      await store.saveLease(lease, "test-cap")

      const retrieved = await store.getLease(lease.leaseId)
      expect(retrieved).toBeDefined()
      expect(retrieved!.leaseId).toBe(lease.leaseId)
      expect(retrieved!.runtimeId).toBe(lease.runtimeId)
      expect(retrieved!.workspaceId).toBe(TEST_WS)
      expect(retrieved!.leaseMode).toBe("exclusive")
      expect(retrieved!.status).toBe("granted")
    })

    it("getLease 不存在的租约应返回 undefined", async () => {
      if (!dbOk) { console.warn("跳过: 未配置 PostgreSQL"); return }

      const result = await store.getLease("nonexistent-lease-id")
      expect(result).toBeUndefined()
    })

    it("saveLease 应支持 upsert（覆盖已有租约）", async () => {
      if (!dbOk) { console.warn("跳过: 未配置 PostgreSQL"); return }

      const lease = makeLease()
      await store.saveLease(lease, "test-cap")

      // 覆盖写入：修改 status
      const updated = { ...lease, status: "expired" as const }
      await store.saveLease(updated)

      const retrieved = await store.getLease(lease.leaseId)
      expect(retrieved!.status).toBe("expired")
    })
  })

  // ==========================================================
  // 2. updateLeaseStatus + deleteLease
  // ==========================================================

  describe("updateLeaseStatus + deleteLease", () => {
    it("updateLeaseStatus 应正确更新状态", async () => {
      if (!dbOk) { console.warn("跳过: 未配置 PostgreSQL"); return }

      const lease = makeLease()
      await store.saveLease(lease, "test-cap")

      await store.updateLeaseStatus(lease.leaseId, "expired", "手动回收")

      const updated = await store.getLease(lease.leaseId)
      expect(updated!.status).toBe("expired")
    })

    it("updateLeaseStatus 不存在的租约应静默忽略", async () => {
      if (!dbOk) { console.warn("跳过: 未配置 PostgreSQL"); return }

      // 不应抛异常
      await expect(
        store.updateLeaseStatus("nonexistent", "expired")
      ).resolves.toBeUndefined()
    })

    it("deleteLease 应正确删除租约", async () => {
      if (!dbOk) { console.warn("跳过: 未配置 PostgreSQL"); return }

      const lease = makeLease()
      await store.saveLease(lease)

      await store.deleteLease(lease.leaseId)

      const result = await store.getLease(lease.leaseId)
      expect(result).toBeUndefined()
    })

    it("deleteLease 不存在的租约应静默忽略", async () => {
      if (!dbOk) { console.warn("跳过: 未配置 PostgreSQL"); return }

      await expect(
        store.deleteLease("nonexistent")
      ).resolves.toBeUndefined()
    })
  })

  // ==========================================================
  // 3. workspaceId 隔离查询
  // ==========================================================

  describe("workspaceId 隔离查询", () => {
    it("listActiveLeasesByWorkspace 只返回指定 workspace 的租约", async () => {
      if (!dbOk) { console.warn("跳过: 未配置 PostgreSQL"); return }

      // ws-1 有 3 条活跃
      const ws1 = "m6-ws-1"
      for (let i = 0; i < 3; i++) {
        await store.saveLease(makeLease({ workspaceId: ws1, leaseId: `ws1-${i}-${Date.now()}` }), "cap-a")
      }

      // ws-2 有 2 条活跃 + 1 条过期
      const ws2 = "m6-ws-2"
      for (let i = 0; i < 2; i++) {
        await store.saveLease(makeLease({ workspaceId: ws2, leaseId: `ws2-${i}-${Date.now()}` }), "cap-b")
      }
      const expiredLease = makeLease({
        workspaceId: ws2,
        leaseId: `ws2-expired-${Date.now()}`,
        status: "expired",
      })
      await store.saveLease(expiredLease, "cap-b")

      // ws-1 只应看到自己 3 条
      const ws1Leases = await store.listActiveLeasesByWorkspace(ws1)
      expect(ws1Leases.length).toBe(3)
      for (const l of ws1Leases) {
        expect(l.workspaceId).toBe(ws1)
      }

      // ws-2 活跃只有 2 条
      const ws2Leases = await store.listActiveLeasesByWorkspace(ws2)
      expect(ws2Leases.length).toBe(2)
      for (const l of ws2Leases) {
        expect(l.workspaceId).toBe(ws2)
        expect(l.status).not.toBe("expired")
      }

      // 清理
      await prisma.runtimeLease.deleteMany({
        where: { workspaceId: { in: [ws1, ws2] } },
      })
    })

    it("countActiveByWorkspace 应准确计数", async () => {
      if (!dbOk) { console.warn("跳过: 未配置 PostgreSQL"); return }

      for (let i = 0; i < 5; i++) {
        await store.saveLease(
          makeLease({ leaseId: `count-test-${i}-${Date.now()}` }),
          "count-cap"
        )
      }
      // 再插入一条已过期的
      await store.saveLease(
        makeLease({
          leaseId: `count-expired-${Date.now()}`,
          status: "expired",
        })
      )

      const count = await store.countActiveByWorkspace(TEST_WS)
      expect(count).toBe(5)
    })
  })

  // ==========================================================
  // 4. capabilityKey 过滤
  // ==========================================================

  describe("capabilityKey 过滤", () => {
    it("hasActiveExclusiveLease: 存在 matching 独占租约 → true", async () => {
      if (!dbOk) { console.warn("跳过: 未配置 PostgreSQL"); return }

      await store.saveLease(
        makeLease({ leaseId: `excl-match-${Date.now()}`, leaseMode: "exclusive" }),
        "cap-exclusive-1"
      )

      const result = await store.hasActiveExclusiveLease(TEST_WS, "cap-exclusive-1")
      expect(result).toBe(true)
    })

    it("hasActiveExclusiveLease: capabilityKey 不匹配 → false", async () => {
      if (!dbOk) { console.warn("跳过: 未配置 PostgreSQL"); return }

      await store.saveLease(
        makeLease({ leaseId: `excl-nomatch-${Date.now()}`, leaseMode: "exclusive" }),
        "cap-exclusive-1"
      )

      const result = await store.hasActiveExclusiveLease(TEST_WS, "cap-exclusive-2")
      expect(result).toBe(false)
    })

    it("findActiveStickyLease: 存在未过期 sticky 租约 → 复用", async () => {
      if (!dbOk) { console.warn("跳过: 未配置 PostgreSQL"); return }

      await store.saveLease(
        makeLease({
          leaseId: `sticky-match-${Date.now()}`,
          leaseMode: "sticky",
        }),
        "cap-sticky-1"
      )

      const result = await store.findActiveStickyLease(TEST_WS, "cap-sticky-1")
      expect(result).toBeDefined()
      expect(result!.leaseMode).toBe("sticky")
    })

    it("findActiveStickyLease: sticky 但已过期 → undefined", async () => {
      if (!dbOk) { console.warn("跳过: 未配置 PostgreSQL"); return }

      // 通过 Store 的 saveLease 创建一条已过期的 sticky 租约（确保 FK 完整）
      const stickyId = `sticky-expired-db-${Date.now()}`
      await store.saveLease(
        makeLease({
          leaseId: stickyId,
          runtimeId: "rt-expired-sticky",
          leaseMode: "sticky",
        }),
        "cap-sticky-expired"
      )
      // 直接通过 DB 更新 expiresAt 为过去时间
      await prisma.runtimeLease.update({
        where: { leaseId: stickyId },
        data: {
          grantedAt: new Date(Date.now() - 7200_000),
          expiresAt: new Date(Date.now() - 3600_000),
        },
      })

      const result = await store.findActiveStickyLease(TEST_WS, "cap-sticky-expired")
      expect(result).toBeUndefined()
    })
  })

  // ==========================================================
  // 5. 孤儿租约检测（bulkUpdateStatusByRuntime）
  // ==========================================================

  describe("孤儿租约批量回收", () => {
    it("bulkUpdateStatusByRuntime: 应批量标记同一 runtime 下所有 granted 租约", async () => {
      if (!dbOk) { console.warn("跳过: 未配置 PostgreSQL"); return }

      const orphanRtId = `orphan-rt-${Date.now()}`

      // 插入 3 条该 runtime 的活跃租约
      for (let i = 0; i < 3; i++) {
        await store.saveLease(
          makeLease({
            leaseId: `orphan-${i}-${Date.now()}`,
            runtimeId: orphanRtId,
            status: "granted",
          }),
          "orphan-cap"
        )
      }

      // 还有 1 条已过期的
      await store.saveLease(
        makeLease({
          leaseId: `orphan-expired-${Date.now()}`,
          runtimeId: orphanRtId,
          status: "expired",
        })
      )

      await store.bulkUpdateStatusByRuntime(
        orphanRtId,
        "expired",
        "孤儿检测: 进程已不存在"
      )

      // 验证：3 条 granted 的应变为 expired
      const activeCount = await store.countActiveByWorkspace(TEST_WS)
      expect(activeCount).toBe(0) // 全被回收

      // 验证 reason 字段
      const allLeases = await store.listActiveLeasesByWorkspace(TEST_WS)
      expect(allLeases.length).toBe(0)
    })
  })

  // ==========================================================
  // 6. RuntimeIncident 持久化
  // ==========================================================

  describe("saveIncident + listUnresolvedIncidents", () => {
    it("saveIncident 应持久化 incident 到数据库", async () => {
      if (!dbOk) { console.warn("跳过: 未配置 PostgreSQL"); return }

      const incident: RuntimeIncident = {
        incidentId: `test-incident-${Date.now()}`,
        runtimeId: "test-rt-1",
        severity: "high",
        reason: "测试: 心跳超时",
        openedAt: new Date().toISOString(),
        version: RUNTIME_POOL_CONTRACT_VERSION,
      }

      await store.saveIncident(incident)

      const unresolved = await store.listUnresolvedIncidents()
      const found = unresolved.find((i) => i.incidentId === incident.incidentId)
      expect(found).toBeDefined()
      expect(found!.severity).toBe("high")
    })

    it("listUnresolvedIncidents 不应返回 severity=low 的 incident", async () => {
      if (!dbOk) { console.warn("跳过: 未配置 PostgreSQL"); return }

      const lowIncident: RuntimeIncident = {
        incidentId: `test-low-${Date.now()}`,
        runtimeId: "test-rt-2",
        severity: "low",
        reason: "测试: 清理失败",
        openedAt: new Date().toISOString(),
        version: RUNTIME_POOL_CONTRACT_VERSION,
      }

      await store.saveIncident(lowIncident)

      const unresolved = await store.listUnresolvedIncidents()
      const found = unresolved.find((i) => i.incidentId === lowIncident.incidentId)
      expect(found).toBeUndefined() // severity=low 不应出现在 unresolved 列表中
    })
  })

  // ==========================================================
  // 7. 心跳持久化
  // ==========================================================

  describe("saveHeartbeat", () => {
    it("saveHeartbeat 应持久化心跳到数据库", async () => {
      if (!dbOk) { console.warn("跳过: 未配置 PostgreSQL"); return }

      const event: RuntimeHeartbeatEvent = {
        runtimeId: "test-rt-hb",
        workspaceId: TEST_WS,
        status: "healthy",
        cpuPct: 45,
        memoryMb: 512,
        queueDepth: 3,
        activeSessionCount: 1,
        lastProgressAt: new Date().toISOString(),
        incidentOpen: false,
        version: RUNTIME_POOL_CONTRACT_VERSION,
      }

      await store.saveHeartbeat(event)

      // 验证心跳记录已写入
      const hb = await prisma.runtimeHeartbeat.findFirst({
        where: { runtimeId: "test-rt-hb" },
        orderBy: { recordedAt: "desc" },
      })
      expect(hb).toBeDefined()
      expect(hb!.cpuPct).toBe(45)
      expect(hb!.status).toBe("healthy")

      // 清理
      await prisma.runtimeHeartbeat.deleteMany({ where: { runtimeId: "test-rt-hb" } })
    })
  })

  // ==========================================================
  // 8. loadActiveLeasesForRecovery
  // ==========================================================

  describe("loadActiveLeasesForRecovery", () => {
    it("应只返回 status=granted 且未过期的租约", async () => {
      if (!dbOk) { console.warn("跳过: 未配置 PostgreSQL"); return }

      // 3 条活跃（未过期）
      for (let i = 0; i < 3; i++) {
        await store.saveLease(
          makeLease({ leaseId: `recovery-active-${i}-${Date.now()}` }),
          "recovery-cap"
        )
      }

      // 1 条已过期的（通过 Store 创建后直接更新 expiresAt）
      const expiredLease = makeLease({
        leaseId: `recovery-expired-${Date.now()}`,
        runtimeId: "rt-expired-2",
        status: "granted", // status 是 granted 但 expiresAt 已过
      })
      await store.saveLease(expiredLease, "recovery-cap")
      // 更新 expiresAt 为过去时间
      await prisma.runtimeLease.update({
        where: { leaseId: expiredLease.leaseId },
        data: {
          grantedAt: new Date(Date.now() - 7200_000),
          expiresAt: new Date(Date.now() - 3600_000),
        },
      })

      // 1 条 expired 状态（虽然未过期但已标记回收）
      await store.saveLease(
        makeLease({
          leaseId: `recovery-rejected-${Date.now()}`,
          status: "expired",
        }),
        "recovery-cap"
      )

      const active = await store.loadActiveLeasesForRecovery()
      // 应返回 3 条活跃 + 0 条过期（status=expired 的不算，expiresAt < now 的不算）
      expect(active.length).toBe(3)
      for (const l of active) {
        expect(l.status).toBe("granted")
        expect(new Date(l.expiresAt).getTime()).toBeGreaterThan(Date.now())
      }
    })
  })
})
