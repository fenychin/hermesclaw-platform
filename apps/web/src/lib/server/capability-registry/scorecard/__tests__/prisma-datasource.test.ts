/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * 真实 Scorecard 数据源单测（N5 follow-up：prisma 适配器）
 *
 * 覆盖：getRuntimeStatus / getSafetyIncidents（事故映射）/ getHistoricalEpochs
 * （checkpoint + epoch 状态 → EpochRecord，无终态质量则跳过）。
 */
import { describe, it, expect, vi } from "vitest"
import { createPrismaScorecardDataSource } from "../prisma-datasource"

const mocks = vi.hoisted(() => ({
  statusFindFirst: vi.fn(),
  auditEventFindMany: vi.fn(),
  checkpointFindMany: vi.fn(),
  epochFindMany: vi.fn(),
  implFindMany: vi.fn(),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    orrixCapabilityRuntimeStatus: { findFirst: (...a: any[]) => mocks.statusFindFirst(...a) },
    orrixCapabilityAuditEvent: { findMany: (...a: any[]) => mocks.auditEventFindMany(...a) },
    orrixCaseCheckpoint: { findMany: (...a: any[]) => mocks.checkpointFindMany(...a) },
    orrixCaseEpoch: { findMany: (...a: any[]) => mocks.epochFindMany(...a) },
    orrixCapabilityImplementation: { findMany: (...a: any[]) => mocks.implFindMany(...a) },
  },
}))

const statusPayload = {
  implementationId: "impl.a",
  observedAt: "2026-08-14T00:00:00.000Z",
  availability: "healthy",
  activeInstances: 1,
  rollingWindow: {
    windowMinutes: 60, sampleSize: 100, successRate: 0.99, schemaPassRate: 0.95,
    evidenceCoverage: 0.85, policyViolationRate: 0.01, p50LatencyMs: 200,
    p95LatencyMs: 400, avgCostUsd: 0.5, humanOverrideRate: 0.02,
  },
  circuitBreaker: { state: "closed", openedAt: null, reason: null },
}

describe("createPrismaScorecardDataSource", () => {
  it("getRuntimeStatus：命中返回 payload，未命中返回 null", async () => {
    mocks.statusFindFirst.mockResolvedValue({ payload: statusPayload })
    const ds = createPrismaScorecardDataSource("ws-1")
    const status = await ds.getRuntimeStatus("impl.a")
    expect(status?.implementationId).toBe("impl.a")

    mocks.statusFindFirst.mockResolvedValue(null)
    expect(await ds.getRuntimeStatus("impl.a")).toBeNull()
  })

  it("getSafetyIncidents：事故事件映射为事故类型（去重）", async () => {
    mocks.auditEventFindMany.mockResolvedValue([
      { eventType: "capability.incident.security" },
      { eventType: "capability.incident.security" },
      { eventType: "capability.incident.forged-receipt" },
      { eventType: "capability.route.selected" }, // 非事故事件应被过滤
    ])
    const ds = createPrismaScorecardDataSource("ws-1")
    const incidents = await ds.getSafetyIncidents("impl.a")
    expect(incidents).toEqual(["security", "forged-receipt"])
  })

  it("getHistoricalEpochs：checkpoint 能力 + epoch 终态 → EpochRecord，RUNNING 跳过", async () => {
    mocks.checkpointFindMany.mockResolvedValue([
      {
        caseId: "case-1",
        epochNo: 1,
        frozenVersions: { capabilityVersions: { "cap.a": "1.0.0", "cap.b": "1.0.0" } },
      },
      {
        caseId: "case-2",
        epochNo: 1,
        frozenVersions: { capabilityVersions: { "cap.a": "1.0.0" } },
      },
    ])
    mocks.epochFindMany.mockResolvedValue([
      { caseId: "case-1", epochNo: 1, status: "COMPLETED" },
      { caseId: "case-2", epochNo: 1, status: "RUNNING" },
    ])
    mocks.implFindMany.mockResolvedValue([]) // 无映射 → 回退原键
    const ds = createPrismaScorecardDataSource("ws-1")
    const epochs = await ds.getHistoricalEpochs("cap.a")
    // case-1 COMPLETED → quality 1；case-2 RUNNING → 跳过
    expect(epochs).toHaveLength(1)
    expect(epochs[0]).toEqual({ capabilities: ["cap.a", "cap.b"], quality: 1 })
  })

  it("getHistoricalEpochs：implementationId 键 → 映射为 capabilityId", async () => {
    mocks.checkpointFindMany.mockResolvedValue([
      {
        caseId: "case-1",
        epochNo: 1,
        frozenVersions: { capabilityVersions: { "pack.x.y.v1": "1.0.0" } },
        contextSnapshot: { quality: 0.9 },
      },
    ])
    mocks.epochFindMany.mockResolvedValue([{ caseId: "case-1", epochNo: 1, status: "COMPLETED" }])
    mocks.implFindMany.mockResolvedValue([{ implementationId: "pack.x.y.v1", capabilityId: "x.y.z" }])
    const ds = createPrismaScorecardDataSource("ws-1")
    const epochs = await ds.getHistoricalEpochs("x.y.z")
    expect(epochs).toHaveLength(1)
    expect(epochs[0]).toEqual({ capabilities: ["x.y.z"], quality: 0.9 })
  })

  it("getHistoricalEpochs：无 checkpoint 或无能力 → 空列表（不凑数）", async () => {
    mocks.checkpointFindMany.mockResolvedValue([])
    const ds = createPrismaScorecardDataSource("ws-1")
    expect(await ds.getHistoricalEpochs("cap.a")).toEqual([])
  })
})
