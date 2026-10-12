/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * 能力晋升服务单测（N5 follow-up：DB 接线）
 *
 * 覆盖：computeScorecard（只读五维 EvaluationReport + 404）/
 *       promoteCapability 门禁不达标 → proposed=false 且不产审批单。
 */
import { describe, it, expect, vi } from "vitest"
import { computeScorecard, promoteCapability } from "../promotion-service"
import { RegistryServiceError } from "../../registry-service"

const mocks = vi.hoisted(() => ({
  implFindFirst: vi.fn(),
  statusFindFirst: vi.fn(),
  auditEventFindMany: vi.fn(),
  checkpointFindMany: vi.fn(),
  epochFindMany: vi.fn(),
  auditedRegistryWrite: vi.fn(),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    orrixCapabilityImplementation: { findFirst: (...a: any[]) => mocks.implFindFirst(...a) },
    orrixCapabilityRuntimeStatus: { findFirst: (...a: any[]) => mocks.statusFindFirst(...a) },
    orrixCapabilityAuditEvent: { findMany: (...a: any[]) => mocks.auditEventFindMany(...a) },
    orrixCaseCheckpoint: { findMany: (...a: any[]) => mocks.checkpointFindMany(...a) },
    orrixCaseEpoch: { findMany: (...a: any[]) => mocks.epochFindMany(...a) },
  },
}))
vi.mock("../../fail-closed-audit", () => ({
  auditedRegistryWrite: (...a: any[]) => mocks.auditedRegistryWrite(...a),
}))

const implRow = {
  implementationId: "impl.a",
  capabilityId: "trade.quote.generate",
  lifecycle: "canary",
}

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

function resetReadMocks(status: unknown) {
  mocks.implFindFirst.mockResolvedValue(implRow)
  mocks.statusFindFirst.mockResolvedValue(status)
  mocks.auditEventFindMany.mockResolvedValue([])
  mocks.checkpointFindMany.mockResolvedValue([])
  mocks.epochFindMany.mockResolvedValue([])
}

describe("computeScorecard（只读五维）", () => {
  it("返回 reportType=capability_scorecard 的 EvaluationReport", async () => {
    resetReadMocks({ payload: statusPayload })
    const report = await computeScorecard("ws-1", "impl.a")
    expect(report.reportType).toBe("capability_scorecard")
    expect(report.analysis.dimensions).toHaveLength(5)
  })

  it("样本量 0 → 全维度 insufficient_data（如实返回）", async () => {
    resetReadMocks(null)
    const report = await computeScorecard("ws-1", "impl.a")
    expect(report.analysis.confidence).toBe("insufficient_data")
    for (const d of report.analysis.dimensions!) {
      expect(d.status).toBe("insufficient_data")
    }
  })

  it("实现不存在 → 404", async () => {
    mocks.implFindFirst.mockResolvedValue(null)
    await expect(computeScorecard("ws-1", "unknown")).rejects.toBeInstanceOf(RegistryServiceError)
  })
})

describe("promoteCapability（触发晋升）", () => {
  it("样本量不足 → proposed=false + INSUFFICIENT_DATA，不产审批单", async () => {
    resetReadMocks(null)
    mocks.auditedRegistryWrite.mockResolvedValue(undefined)
    const result = await promoteCapability(
      { workspaceId: "ws-1", actorId: "admin", role: "ADMIN", policySnapshotVersion: "snap-1" },
      "impl.a",
      "active",
    )
    expect(result.proposed).toBe(false)
    expect(result.blockedReasons).toContain("INSUFFICIENT_DATA")
    // 写 rejected 审计（fail-closed 审计被调用）
    expect(mocks.auditedRegistryWrite).toHaveBeenCalledTimes(1)
  })
})
