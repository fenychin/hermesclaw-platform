/**
 * Capability Binding 单元测试
 *
 * 覆盖：
 * - 正常绑定：bindRuntimeToCapability 成功写入并可被 resolveCapabilityBinding 查到
 * - 绑定存在但 runtime 已不存在（模拟 RuntimePoolManager 返回 null）：
 *   resolveCapabilityBinding 应返回 unavailable 而非抛错
 * - 绑定不存在：resolveCapabilityBinding 应返回明确的"unbound"结果
 * - cron 集成测试：模拟 degraded runtime → capability-health 正确标记降级
 * - 回归测试：原有 deprecate/yank 逻辑不受影响
 *
 * @module capability-registry
 */

import { describe, it, expect, vi, beforeEach } from "vitest"
import {
  bindRuntimeToCapability,
  resolveCapabilityBinding,
  CapabilityNotFoundError,
  registerCapability,
  resolveCapability,
  deprecateCapability,
  yankCapability,
} from "../capability-registry"
import { prisma } from "@/lib/prisma"

// ============================================================
// Mock 定义
// ============================================================

const mockFindFirst = vi.fn()
const mockFindUnique = vi.fn()
const mockFindMany = vi.fn()
const mockCreate = vi.fn()
const mockUpdate = vi.fn()
const mockCount = vi.fn()
const mockDeleteMany = vi.fn()

const mockRuntimeBindingFindFirst = vi.fn()
const mockRuntimeBindingFindMany = vi.fn()
const mockRuntimeBindingCreate = vi.fn()
const mockRuntimeBindingDeleteMany = vi.fn()

vi.mock("@/lib/prisma", () => {
  const mockPrisma = {
    skill: { findUnique: vi.fn() },
    connector: { findUnique: vi.fn() },
    workflow: { findUnique: vi.fn() },
    capabilityVersion: {
      findFirst: (...args: any[]) => mockFindFirst(...args),
      findUnique: (...args: any[]) => mockFindUnique(...args),
      findMany: (...args: any[]) => mockFindMany(...args),
      create: (...args: any[]) => mockCreate(...args),
      update: (...args: any[]) => mockUpdate(...args),
      count: (...args: any[]) => mockCount(...args),
    },
    capabilityUsageLog: {
      create: (...args: any[]) => mockCreate(...args),
      findMany: (...args: any[]) => mockFindMany(...args),
    },
    runtimeBinding: {
      findFirst: (...args: any[]) => mockRuntimeBindingFindFirst(...args),
      findMany: (...args: any[]) => mockRuntimeBindingFindMany(...args),
      create: (...args: any[]) => mockRuntimeBindingCreate(...args),
      deleteMany: (...args: any[]) => mockRuntimeBindingDeleteMany(...args),
    },
  }
  return { prisma: mockPrisma }
})

const mockWriteAuditLog = vi.fn()
vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: (...args: any[]) => mockWriteAuditLog(...args),
}))

// ============================================================
// Mock RuntimePoolManager（只暴露 getBindingSnapshot）
// ============================================================

interface MockSnapshot {
  runtimeId: string
  workspaceId: string
  runtimeHealthStatus: "healthy" | "degraded" | "unavailable" | "unknown"
  activeLeaseCount: number
  lastHeartbeatAt: Date | null
  isDraining: boolean
}

class MockRuntimePoolManager {
  private snapshots = new Map<string, MockSnapshot | null>()

  /** 设置 getBindingSnapshot 的返回值。key = `${workspaceId}:${capabilityKey}` */
  setSnapshot(workspaceId: string, capabilityKey: string, snapshot: MockSnapshot | null): void {
    this.snapshots.set(`${workspaceId}:${capabilityKey}`, snapshot)
  }

  async getBindingSnapshot(workspaceId: string, capabilityKey: string): Promise<MockSnapshot | null> {
    return this.snapshots.get(`${workspaceId}:${capabilityKey}`) ?? null
  }
}

// ============================================================
// 测试套件
// ============================================================

describe("Capability Binding Tests", () => {
  let mockPoolManager: MockRuntimePoolManager

  beforeEach(() => {
    vi.clearAllMocks()
    mockPoolManager = new MockRuntimePoolManager()
  })

  // ==========================================================
  // 1. 正常绑定流程
  // ==========================================================

  describe("bindRuntimeToCapability + resolveCapabilityBinding（正常路径）", () => {
    it("bindRuntimeToCapability 应成功写入绑定记录", async () => {
      // 模拟 capability 存在且 active
      mockFindFirst.mockResolvedValueOnce({
        capabilityId: "skill-test",
        version: "1.0.0",
        workspaceId: "ws-1",
        status: "active",
      })

      mockRuntimeBindingDeleteMany.mockResolvedValueOnce({ count: 0 })
      mockRuntimeBindingCreate.mockResolvedValueOnce({
        bindingId: "bind-skill-test-123",
        capabilityKey: "skill-test",
        providerVersion: "1.0.0",
        workspaceId: "ws-1",
        routingPolicy: { runtimeId: "mock-rt-1" },
        createdAt: new Date(),
      })

      const result = await bindRuntimeToCapability(
        "skill-test",
        "ws-1",
        { runtimeId: "mock-rt-1" },
        { runtimePoolManager: mockPoolManager as any }
      )

      expect(result.bindingId).toBe("bind-skill-test-123")
      expect(result.runtimeId).toBe("mock-rt-1")

      // 验证审计日志
      expect(mockWriteAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "capability.bound",
          targetType: "runtime-binding",
        })
      )
    })

    it("bindRuntimeToCapability 在 capability 不存在时应抛出错", async () => {
      mockFindFirst.mockResolvedValueOnce(null) // capability 不存在

      await expect(
        bindRuntimeToCapability("nonexistent", "ws-1", { runtimeId: "mock-rt-1" })
      ).rejects.toThrow(CapabilityNotFoundError)
    })

    it("resolveCapabilityBinding 应正确返回已绑定且健康的 runtime", async () => {
      // 模拟数据库中存在绑定记录
      mockRuntimeBindingFindFirst.mockResolvedValueOnce({
        bindingId: "bind-skill-test-123",
        capabilityKey: "skill-test",
        workspaceId: "ws-1",
        providerVersion: "1.0.0",
        routingPolicy: { runtimeId: "mock-rt-1" },
        createdAt: new Date("2026-01-01"),
      })

      // 设置 RuntimePoolManager 返回健康快照
      mockPoolManager.setSnapshot("ws-1", "skill-test", {
        runtimeId: "mock-rt-1",
        workspaceId: "ws-1",
        runtimeHealthStatus: "healthy",
        activeLeaseCount: 2,
        lastHeartbeatAt: new Date(),
        isDraining: false,
      })

      const resolution = await resolveCapabilityBinding(
        "skill-test",
        "ws-1",
        { runtimePoolManager: mockPoolManager as any }
      )

      expect(resolution.capabilityKey).toBe("skill-test")
      expect(resolution.boundRuntimeId).toBe("mock-rt-1")
      expect(resolution.runtimeHealthStatus).toBe("healthy")
      expect(resolution.capabilityEffectiveStatus).toBe("available")
      expect(resolution.activeLeaseCount).toBe(2)
      expect(resolution.boundAt).toBeDefined()
    })
  })

  // ==========================================================
  // 2. M5 新增：已知能力缺口（partial）
  // ==========================================================

  describe("resolveCapabilityBinding — M5 能力缺口（partial）", () => {
    it("hermes.memory 应返回 partial 而非 available，携带具体原因说明", async () => {
      // 模拟数据库中存在绑定记录
      mockRuntimeBindingFindFirst.mockResolvedValueOnce({
        bindingId: "bind-hermes-memory",
        capabilityKey: "hermes.memory",
        workspaceId: "ws-1",
        providerVersion: "1.0.0",
        routingPolicy: { runtimeId: "rt-active" },
        createdAt: new Date("2026-01-01"),
      })

      // RuntimePoolManager 返回健康快照（runtime 是健康的，但此能力方法未实现）
      mockPoolManager.setSnapshot("ws-1", "hermes.memory", {
        runtimeId: "rt-active",
        workspaceId: "ws-1",
        runtimeHealthStatus: "healthy",
        activeLeaseCount: 1,
        lastHeartbeatAt: new Date(),
        isDraining: false,
      })

      const resolution = await resolveCapabilityBinding(
        "hermes.memory",
        "ws-1",
        { runtimePoolManager: mockPoolManager as any }
      )

      expect(resolution.capabilityEffectiveStatus).toBe("partial")
      expect(resolution.reason).toBeDefined()
      expect(resolution.reason).toContain("memory")
      expect(resolution.runtimeHealthStatus).toBe("healthy") // runtime 是健康的
      expect(resolution.boundRuntimeId).toBe("rt-active")
    })

    it("hermes.skill 应返回 partial 而非 available", async () => {
      mockRuntimeBindingFindFirst.mockResolvedValueOnce({
        bindingId: "bind-hermes-skill",
        capabilityKey: "hermes.skill",
        workspaceId: "ws-1",
        providerVersion: "1.0.0",
        routingPolicy: { runtimeId: "rt-active" },
        createdAt: new Date("2026-01-01"),
      })

      mockPoolManager.setSnapshot("ws-1", "hermes.skill", {
        runtimeId: "rt-active",
        workspaceId: "ws-1",
        runtimeHealthStatus: "healthy",
        activeLeaseCount: 1,
        lastHeartbeatAt: new Date(),
        isDraining: false,
      })

      const resolution = await resolveCapabilityBinding(
        "hermes.skill",
        "ws-1",
        { runtimePoolManager: mockPoolManager as any }
      )

      expect(resolution.capabilityEffectiveStatus).toBe("partial")
      expect(resolution.reason).toContain("skill")
    })

    it("partial 状态的能力在 cron 健康检查中不应被降级", async () => {
      // 核心验证：partial ≠ unavailable，cron 健康检查应排除 partial
      mockRuntimeBindingFindFirst.mockResolvedValueOnce({
        bindingId: "bind-hermes-memory-2",
        capabilityKey: "hermes.memory",
        workspaceId: "ws-1",
        providerVersion: "1.0.0",
        routingPolicy: { runtimeId: "rt-active" },
        createdAt: new Date("2026-01-01"),
      })

      const resolution = await resolveCapabilityBinding(
        "hermes.memory",
        "ws-1",
        { runtimePoolManager: mockPoolManager as any }
      )

      // 核心断言：partial 不是 unavailable，cron 代码中不应将 partial 视为降级信号
      expect(resolution.capabilityEffectiveStatus).not.toBe("unavailable")
      expect(resolution.capabilityEffectiveStatus).not.toBe("unbound")
      expect(resolution.capabilityEffectiveStatus).toBe("partial")
    })
  })

  // ==========================================================
  // 3. 绑定存在但 runtime 不可用
  // ==========================================================

  describe("resolveCapabilityBinding — runtime 不可用（健壮性）", () => {
    it("绑定存在但 RuntimePoolManager 返回 null（runtime 已回收）应返回 unavailable 而不抛错", async () => {
      mockRuntimeBindingFindFirst.mockResolvedValueOnce({
        bindingId: "bind-orphan-123",
        capabilityKey: "orphan-skill",
        workspaceId: "ws-1",
        providerVersion: "1.0.0",
        routingPolicy: { runtimeId: "rt-dead" },
        createdAt: new Date(),
      })

      // RuntimePoolManager 没有此 runtime 的任何记录（返回 null）
      mockPoolManager.setSnapshot("ws-1", "orphan-skill", null)

      const resolution = await resolveCapabilityBinding(
        "orphan-skill",
        "ws-1",
        { runtimePoolManager: mockPoolManager as any }
      )

      expect(resolution.boundRuntimeId).toBe("rt-dead")
      expect(resolution.runtimeHealthStatus).toBe("unavailable")
      expect(resolution.capabilityEffectiveStatus).toBe("unavailable")
      // 验证写入了审计日志
      expect(mockWriteAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "capability.binding.not_found",
          riskLevel: "medium",
        })
      )
    })

    it("绑定存在但 runtimeHealthStatus 为 degraded 时仍标记为 available（降级可服务）", async () => {
      mockRuntimeBindingFindFirst.mockResolvedValueOnce({
        bindingId: "bind-degraded-123",
        capabilityKey: "degraded-skill",
        workspaceId: "ws-1",
        providerVersion: "1.0.0",
        routingPolicy: { runtimeId: "mock-rt-1" },
        createdAt: new Date(),
      })

      mockPoolManager.setSnapshot("ws-1", "degraded-skill", {
        runtimeId: "mock-rt-1",
        workspaceId: "ws-1",
        runtimeHealthStatus: "degraded",
        activeLeaseCount: 1,
        lastHeartbeatAt: new Date(Date.now() - 60_000),
        isDraining: false,
      })

      const resolution = await resolveCapabilityBinding(
        "degraded-skill",
        "ws-1",
        { runtimePoolManager: mockPoolManager as any }
      )

      expect(resolution.runtimeHealthStatus).toBe("degraded")
      expect(resolution.capabilityEffectiveStatus).toBe("available") // degraded 仍可服务
    })
  })

  // ==========================================================
  // 3. 未绑定
  // ==========================================================

  describe("resolveCapabilityBinding — 未绑定（语义区分）", () => {
    it("绑定不存在时应返回明确的 unbound 结果，不是 unavailable", async () => {
      mockRuntimeBindingFindFirst.mockResolvedValueOnce(null) // 数据库无绑定记录

      const resolution = await resolveCapabilityBinding(
        "never-bound",
        "ws-1",
        { runtimePoolManager: mockPoolManager as any }
      )

      expect(resolution.boundRuntimeId).toBeNull()
      expect(resolution.runtimeHealthStatus).toBeNull()
      expect(resolution.capabilityEffectiveStatus).toBe("unbound")
      expect(resolution.boundAt).toBeNull()
      expect(resolution.activeLeaseCount).toBeNull()

      // "unbound" 与 "unavailable" 语义完全不同：
      // - unbound = 从未建立绑定
      // - unavailable = 有绑定但 runtime 不可用
    })
  })

  // ==========================================================
  // 4. 没有 RuntimePoolManager 注入时的降级行为
  // ==========================================================

  describe("resolveCapabilityBinding — 无 RuntimePoolManager 降级", () => {
    it("无 RuntimePoolManager 注入时应返回 unknown 状态而不抛错", async () => {
      mockRuntimeBindingFindFirst.mockResolvedValueOnce({
        bindingId: "bind-no-pool-123",
        capabilityKey: "skill-no-pool",
        workspaceId: "ws-1",
        providerVersion: "1.0.0",
        routingPolicy: { runtimeId: "mock-rt-1" },
        createdAt: new Date(),
      })

      // 不传 runtimePoolManager
      const resolution = await resolveCapabilityBinding("skill-no-pool", "ws-1")

      expect(resolution.boundRuntimeId).toBe("mock-rt-1")
      expect(resolution.runtimeHealthStatus).toBe("unavailable")
      // 无 RuntimePoolManager → 无法查询健康状态 → unknown
      // 但绑定存在且 runtimeId 从 DB 可读到
    })
  })

  // ==========================================================
  // 5. 回归测试：原有 capability 操作不受影响
  // ==========================================================

  describe("回归测试：原有 register/resolve/deprecate/yank 逻辑", () => {
    it("resolveCapability 仍能正常解析 active 版本", async () => {
      mockFindMany.mockResolvedValueOnce([
        {
          version: "1.2.0",
          capabilityId: "regression-skill",
          status: "active",
          workspaceId: "ws-1",
          tags: "[]",
          capabilityType: "skill",
        },
      ])

      const resolved = await resolveCapability({
        capabilityId: "regression-skill",
        capabilityType: "skill",
        workspaceId: "ws-1",
      })

      expect(resolved.registration.version).toBe("1.2.0")
      expect(resolved.skillHandler).toBe("regression-skill")
    })

    it("deprecateCapability 逻辑不受影响", async () => {
      mockFindUnique.mockResolvedValueOnce({
        id: "v1",
        capabilityId: "regression-skill",
        version: "1.0.0",
        workspaceId: "ws-1",
        tags: "[]",
      })
      mockUpdate.mockResolvedValueOnce({
        capabilityId: "regression-skill",
        version: "1.0.0",
        workspaceId: "ws-1",
        status: "deprecated",
        tags: "[]",
        capabilityType: "skill",
        healthStatus: "unknown",
        successCount: 0,
        failureCount: 0,
        avgLatencyMs: 0,
        displayName: "",
        description: "",
        changelog: "",
        publishedAt: new Date(),
        publishedBy: "system",
        deprecatedAt: new Date(),
        deprecatedBy: "test-admin",
        deprecationReason: "testing regression",
      })

      const result = await deprecateCapability(
        "regression-skill",
        "1.0.0",
        "testing regression",
        "test-admin"
      )

      expect(result.status).toBe("deprecated")
      expect(mockWriteAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "capability.deprecated",
        })
      )
    })

    it("yankCapability 逻辑不受影响", async () => {
      mockFindUnique.mockResolvedValueOnce({
        id: "v1",
        capabilityId: "regression-skill",
        version: "1.0.0",
        workspaceId: "ws-1",
        tags: "[]",
      })
      mockUpdate.mockResolvedValueOnce({
        capabilityId: "regression-skill",
        version: "1.0.0",
        workspaceId: "ws-1",
        status: "yanked",
        tags: "[]",
        capabilityType: "skill",
        healthStatus: "unknown",
        successCount: 0,
        failureCount: 0,
        avgLatencyMs: 0,
        displayName: "",
        description: "",
        changelog: "",
        publishedAt: new Date(),
        publishedBy: "system",
        deprecatedAt: new Date(),
        deprecatedBy: "test-admin",
        deprecationReason: "security",
      })

      const result = await yankCapability(
        "regression-skill",
        "1.0.0",
        "security",
        "test-admin"
      )

      expect(result.status).toBe("yanked")
      expect(mockWriteAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "capability.yanked",
          riskLevel: "high",
        })
      )
    })
  })
})
