/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * /promote 路由 RBAC 门禁冒烟（N5 follow-up：走 withRBAC 的 HTTP 级鉴权链）
 *
 * 验证 ADMIN 门卫：VIEWER → 403（promoteCapability 不被调用）；ADMIN → 200。
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { POST } from "../route"

const mocks = vi.hoisted(() => ({
  buildWorkspaceContext: vi.fn(),
  buildGovernanceContext: vi.fn(),
  promoteCapability: vi.fn(),
  toEvaluationReport: vi.fn(),
  writeAuditLog: vi.fn(),
}))

vi.mock("@/lib/auth", () => ({
  auth: vi.fn(() => Promise.resolve({ user: { id: "u-1", email: "admin@x.com" } })),
}))
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock("@/lib/workspace", async () => {
  const actual = await vi.importActual<typeof import("@/lib/workspace-roles")>("@/lib/workspace-roles")
  return {
    ...actual,
    buildWorkspaceContext: (...a: any[]) => mocks.buildWorkspaceContext(...a),
    ForbiddenError: class extends Error {},
  }
})
vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: (...a: any[]) => mocks.writeAuditLog(...a),
}))
vi.mock("@/lib/server/capability-registry/registry-service", () => ({
  buildGovernanceContext: (...a: any[]) => mocks.buildGovernanceContext(...a),
  toRegistryErrorResponse: () => null,
}))
vi.mock("@/lib/server/capability-registry/scorecard/promotion-service", () => ({
  promoteCapability: (...a: any[]) => mocks.promoteCapability(...a),
}))
vi.mock("@/lib/server/capability-registry/scorecard/scorecard-builder", () => ({
  toEvaluationReport: (...a: any[]) => mocks.toEvaluationReport(...a),
}))

function makeReq(body: Record<string, unknown>) {
  return new Request("http://localhost/api/v2/capabilities/impl-1/promote", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
}

describe("POST /promote 路由 RBAC 门禁", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.writeAuditLog.mockResolvedValue(undefined)
    mocks.buildGovernanceContext.mockResolvedValue({
      workspaceId: "ws-1", actorId: "u-1", role: "ADMIN", policySnapshotVersion: "snap-1",
    })
    mocks.promoteCapability.mockResolvedValue({
      proposed: false,
      blockedReasons: ["INSUFFICIENT_DATA"],
      scorecard: {
        workspaceId: "ws-1", capabilityId: "cap.a", implementationId: "impl-1",
        evaluatedAt: "2026-08-14T00:00:00.000Z", sampleSize: 0, successRate: 0, windowMinutes: 0,
        dimensions: [], gate: { eligible: false, blockedReasons: ["INSUFFICIENT_DATA"], gateResults: [], insufficientData: true },
        attribution: [], weightSuggestion: { weights: {} as never, basis: "insufficient_data", reason: "" },
      },
    })
    mocks.toEvaluationReport.mockReturnValue({ reportType: "capability_scorecard" })
  })

  it("VIEWER → 403，promoteCapability 不被调用（RBAC 门禁生效）", async () => {
    mocks.buildWorkspaceContext.mockResolvedValue({ workspaceId: "ws-1", role: "VIEWER", userId: "u-1" })
    const res = await POST(makeReq({ target: "shadow" }), { params: Promise.resolve({ id: "impl-1" }) })
    expect(res.status).toBe(403)
    expect(mocks.promoteCapability).not.toHaveBeenCalled()
  })

  it("ADMIN → 200，promoteCapability 被调用（鉴权通过）", async () => {
    mocks.buildWorkspaceContext.mockResolvedValue({ workspaceId: "ws-1", role: "ADMIN", userId: "u-1" })
    const res = await POST(makeReq({ target: "shadow" }), { params: Promise.resolve({ id: "impl-1" }) })
    expect(res.status).toBe(200)
    expect(mocks.promoteCapability).toHaveBeenCalledTimes(1)
    expect(mocks.promoteCapability.mock.calls[0][1]).toBe("impl-1")
    expect(mocks.promoteCapability.mock.calls[0][2]).toBe("shadow")
  })

  it("target 缺失 → 400（业务校验，非 RBAC）", async () => {
    mocks.buildWorkspaceContext.mockResolvedValue({ workspaceId: "ws-1", role: "ADMIN", userId: "u-1" })
    const res = await POST(makeReq({}), { params: Promise.resolve({ id: "impl-1" }) })
    expect(res.status).toBe(400)
    expect(mocks.promoteCapability).not.toHaveBeenCalled()
  })
})
