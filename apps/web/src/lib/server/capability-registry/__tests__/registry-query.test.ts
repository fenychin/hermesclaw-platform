/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from "vitest"
import {
  listCapabilities,
  resolveCapabilities,
  getCapability,
  getScorecard,
} from "../registry-query"

const mocks = vi.hoisted(() => ({
  contractFindMany: vi.fn(),
  contractFindFirst: vi.fn(),
  implFindMany: vi.fn(),
  implFindFirst: vi.fn(),
  bindingFindMany: vi.fn(),
  statusFindFirst: vi.fn(),
  statusFindMany: vi.fn(),
  // 路由审计（read-path best-effort）
  auditEventCreate: vi.fn(),
  auditLogCreate: vi.fn(),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    orrixCapabilityContract: {
      findMany: (...a: any[]) => mocks.contractFindMany(...a),
      findFirst: (...a: any[]) => mocks.contractFindFirst(...a),
    },
    orrixCapabilityImplementation: {
      findMany: (...a: any[]) => mocks.implFindMany(...a),
      findFirst: (...a: any[]) => mocks.implFindFirst(...a),
    },
    orrixCapabilityPolicyBinding: {
      findMany: (...a: any[]) => mocks.bindingFindMany(...a),
    },
    orrixCapabilityRuntimeStatus: {
      findFirst: (...a: any[]) => mocks.statusFindFirst(...a),
      findMany: (...a: any[]) => mocks.statusFindMany(...a),
    },
    orrixCapabilityAuditEvent: {
      create: (...a: any[]) => mocks.auditEventCreate(...a),
    },
    auditLog: {
      create: (...a: any[]) => mocks.auditLogCreate(...a),
    },
  },
}))

const contract = {
  capabilityId: "trade.quote.generate",
  contractVersion: "1.0.0",
  displayName: "报价生成",
  description: "",
  semanticOwner: { type: "orrix-pack", ownerId: "foreign-trade" },
  discovery: { domain: ["foreign-trade"], intentTags: ["quote"], caseTypes: [] },
  io: {
    inputSchemaRef: "schema://x@1",
    outputSchemaRef: "schema://y@1",
    maxInputBytes: 1024,
    maxOutputBytes: 1024,
  },
  evidence: { required: false, requiredEvidenceTypes: [], minCoverage: 0 },
  governance: {
    riskCeiling: "L2",
    sideEffect: "proposal",
    forbiddenDataClasses: ["CONFIDENTIAL"],
    approvalRequired: false,
  },
  lifecycle: "draft",
}

function implPayload(overrides: Record<string, any> = {}) {
  return {
    implementationId: "pack.foreign-trade.quote.generate.v1",
    capabilityId: "trade.quote.generate",
    contractVersionRange: "^1.0.0",
    implementationVersion: "1.0.0",
    owner: { type: "orrix-pack", ownerId: "foreign-trade", teamId: "team-ft" },
    scope: { workspaceId: null, packId: "foreign-trade", regions: [] },
    runtime: { kind: "orrix-core-skill", entryRef: "skill:x", authRef: null, timeoutMs: 30000, maxRetries: 1, maxCostUsd: 1 },
    modelProfile: null,
    permissions: { allowedDataClasses: ["PUBLIC", "INTERNAL"], toolScopes: ["pricing.read"], externalWrite: false },
    quality: { evaluationProfileRef: "eval://x", minSchemaPassRate: 0.9, minEvidenceCoverage: 0.8, minPolicyComplianceRate: 1.0, maxHumanOverrideRate: 0.1 },
    fallback: { mode: "fallback", targets: [] },
    lifecycle: "draft",
    ...overrides,
  }
}

function implRow(overrides: Record<string, any> = {}) {
  const payload = implPayload(overrides.payload ?? {})
  const implementationId = overrides.implementationId ?? payload.implementationId
  return {
    implementationId,
    capabilityId: payload.capabilityId,
    lifecycle: overrides.lifecycle ?? "draft",
    payload: { ...payload, implementationId },
  }
}

describe("registry-query 只读查询层", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.contractFindMany.mockResolvedValue([])
    mocks.contractFindFirst.mockResolvedValue(null)
    mocks.implFindMany.mockResolvedValue([])
    mocks.implFindFirst.mockResolvedValue(null)
    mocks.bindingFindMany.mockResolvedValue([])
    mocks.statusFindFirst.mockResolvedValue(null)
    mocks.statusFindMany.mockResolvedValue([])
    mocks.auditEventCreate.mockResolvedValue({ id: "ae-1" })
    mocks.auditLogCreate.mockResolvedValue({ id: "al-1" })
  })

  describe("listCapabilities workspace 隔离", () => {
    it("查询条件含 OR（模板级 null + 同 workspace）", async () => {
      await listCapabilities({ workspaceId: "ws-1", policySnapshotVersion: "" }, {})
      const where = mocks.contractFindMany.mock.calls[0][0].where
      expect(where.OR).toEqual([{ workspaceId: null }, { workspaceId: "ws-1" }])
    })
  })

  describe("resolveCapabilities 只读 + 稀疏选择（N2-3）", () => {
    beforeEach(() => {
      mocks.contractFindFirst.mockResolvedValue({
        capabilityId: "trade.quote.generate",
        lifecycle: "draft",
        payload: contract,
      })
    })

    it("eligible 填 score，excluded 填 null，selected 填真实值 + 写路由审计", async () => {
      mocks.implFindMany.mockResolvedValue([
        implRow({ lifecycle: "draft" }),
        implRow({ lifecycle: "active", implementationId: "pack.foreign-trade.quote.generate.v2", payload: { contractVersionRange: "^1.0.0", scope: { workspaceId: null } } }),
        implRow({ lifecycle: "active", implementationId: "pack.foreign-trade.quote.generate.v3", payload: { contractVersionRange: "^2.0.0", scope: { workspaceId: null } } }),
      ])

      const result = await resolveCapabilities(
        { workspaceId: "ws-1", policySnapshotVersion: "snap-1", actorId: "u-1" },
        "trade.quote.generate",
      )

      expect(result.candidates).toHaveLength(3)
      // draft → LIFECYCLE_NOT_SELECTABLE（excluded，score null）
      expect(result.candidates[0].exclusionReasons).toContain("LIFECYCLE_NOT_SELECTABLE")
      expect(result.candidates[0].score).toBeNull()
      // range 不匹配 → CONTRACT_VERSION_MISMATCH（excluded，score null）
      expect(result.candidates[2].exclusionReasons).toContain("CONTRACT_VERSION_MISMATCH")
      expect(result.candidates[2].score).toBeNull()
      // active + range 匹配 → eligible（score 非 null）
      expect(result.candidates[1].eligible).toBe(true)
      expect(result.candidates[1].score).not.toBeNull()
      expect(result.candidates[1].scoreBreakdown).not.toBeNull()
      // selected 非 null（唯一 eligible 被选中）
      expect(result.selected).not.toBeNull()
      expect(result.selected?.implementationId).toBe("pack.foreign-trade.quote.generate.v2")
      // 响应 shape 不变（N0 冻结）：仅 score/scoreBreakdown/selected 从 null → 真实值
      expect(Object.keys(result).sort()).toEqual(
        ["candidates", "capabilityId", "policySnapshotVersion", "selected", "taskId", "traceId"].sort(),
      )
      expect(Object.keys(result.candidates[1]).sort()).toEqual(
        ["eligible", "exclusionReasons", "implementationId", "score", "scoreBreakdown"].sort(),
      )
      expect(Object.keys(result.selected!).sort()).toEqual(["implementationId", "mode", "reason"].sort())
      // 路由审计：2 条 excluded + 1 条 selected
      expect(mocks.auditEventCreate).toHaveBeenCalledTimes(3)
      expect(mocks.auditLogCreate).toHaveBeenCalledTimes(3)
    })

    it("N1-R3：批量查状态（单次 findMany，无逐实现 findFirst 的 N+1）", async () => {
      mocks.implFindMany.mockResolvedValue([
        implRow({ lifecycle: "active" }),
        implRow({ lifecycle: "active", implementationId: "pack.foreign-trade.quote.generate.v2" }),
      ])
      await resolveCapabilities({ workspaceId: "ws-1", policySnapshotVersion: "", actorId: "u-1" }, "trade.quote.generate")
      expect(mocks.statusFindMany).toHaveBeenCalledTimes(1)
      expect(mocks.statusFindFirst).not.toHaveBeenCalled()
    })

    it("N1-R4：caseType 过滤（契约 caseTypes 不含 → POLICY_DENIED）", async () => {
      mocks.contractFindFirst.mockResolvedValue({
        capabilityId: "trade.quote.generate",
        lifecycle: "draft",
        payload: { ...contract, discovery: { ...contract.discovery, caseTypes: ["quote"] } },
      })
      mocks.implFindMany.mockResolvedValue([implRow({ lifecycle: "active" })])
      const result = await resolveCapabilities(
        { workspaceId: "ws-1", policySnapshotVersion: "", actorId: "u-1" },
        "trade.quote.generate",
        "invoice",
      )
      expect(result.candidates[0].exclusionReasons).toContain("POLICY_DENIED")
      expect(result.candidates[0].eligible).toBe(false)
    })

    it("selector.enabled=false → 降级直通：score 恒 null + selected null", async () => {
      mocks.implFindMany.mockResolvedValue([implRow({ lifecycle: "active" })])
      const result = await resolveCapabilities(
        { workspaceId: "ws-1", policySnapshotVersion: "", actorId: "u-1" },
        "trade.quote.generate",
        undefined,
        { selectorEnabled: false },
      )
      for (const c of result.candidates) {
        expect(c.score).toBeNull()
        expect(c.scoreBreakdown).toBeNull()
      }
      expect(result.selected).toBeNull()
    })
  })

  describe("getCapability / getScorecard 未找到", () => {
    it("getCapability 未找到抛 404（不泄露存在性）", async () => {
      await expect(
        getCapability({ workspaceId: "ws-1", policySnapshotVersion: "" }, "unknown.capability.x"),
      ).rejects.toMatchObject({ code: "CAPABILITY_NOT_FOUND", httpStatus: 404 })
    })

    it("getScorecard 未找到抛 404", async () => {
      await expect(
        getScorecard({ workspaceId: "ws-1", policySnapshotVersion: "" }, "unknown.impl.v1"),
      ).rejects.toMatchObject({ code: "CAPABILITY_NOT_FOUND", httpStatus: 404 })
    })
  })
})
