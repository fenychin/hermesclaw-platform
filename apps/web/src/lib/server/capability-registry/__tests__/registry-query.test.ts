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
  // 写操作 spy（resolve 只读性：不得被调用）
  anyCreate: vi.fn(),
  anyUpdate: vi.fn(),
  anyDelete: vi.fn(),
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

function implRow(overrides: Record<string, any> = {}) {
  return {
    implementationId: "pack.foreign-trade.quote.generate.v1",
    capabilityId: "trade.quote.generate",
    lifecycle: "draft",
    payload: {
      implementationId: "pack.foreign-trade.quote.generate.v1",
      capabilityId: "trade.quote.generate",
      contractVersionRange: "^1.0.0",
      implementationVersion: "1.0.0",
      scope: { workspaceId: null },
      ...overrides.payload,
    },
    ...overrides,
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
  })

  describe("listCapabilities workspace 隔离", () => {
    it("查询条件含 OR（模板级 null + 同 workspace）", async () => {
      await listCapabilities({ workspaceId: "ws-1", policySnapshotVersion: "" }, {})
      const where = mocks.contractFindMany.mock.calls[0][0].where
      expect(where.OR).toEqual([{ workspaceId: null }, { workspaceId: "ws-1" }])
    })
  })

  describe("resolveCapabilities 只读性", () => {
    beforeEach(() => {
      mocks.contractFindFirst.mockResolvedValue({
        capabilityId: "trade.quote.generate",
        lifecycle: "draft",
        payload: contract,
      })
    })

    it("返回含排除原因的 candidates，score/scoreBreakdown 恒 null", async () => {
      mocks.implFindMany.mockResolvedValue([
        implRow({ lifecycle: "draft" }),
        implRow({ lifecycle: "active", implementationId: "pack.foreign-trade.quote.generate.v2", payload: { implementationId: "pack.foreign-trade.quote.generate.v2", contractVersionRange: "^1.0.0", scope: { workspaceId: null } } }),
        implRow({ lifecycle: "active", implementationId: "pack.foreign-trade.quote.generate.v3", payload: { implementationId: "pack.foreign-trade.quote.generate.v3", contractVersionRange: "^2.0.0", scope: { workspaceId: null } } }),
      ])

      const result = await resolveCapabilities({ workspaceId: "ws-1", policySnapshotVersion: "snap-1" }, "trade.quote.generate")

      expect(result.candidates).toHaveLength(3)
      // draft → LIFECYCLE_NOT_SELECTABLE
      expect(result.candidates[0].exclusionReasons).toContain("LIFECYCLE_NOT_SELECTABLE")
      // range 不匹配 → CONTRACT_VERSION_MISMATCH
      expect(result.candidates[2].exclusionReasons).toContain("CONTRACT_VERSION_MISMATCH")
      // active + range 匹配 → eligible
      expect(result.candidates[1].eligible).toBe(true)
      // score 恒 null（N1 不评分）
      for (const c of result.candidates) {
        expect(c.score).toBeNull()
        expect(c.scoreBreakdown).toBeNull()
      }
      expect(result.selected).toBeNull()
    })

    it("全程零 DB 写（无 create/update/delete 调用）", async () => {
      mocks.implFindMany.mockResolvedValue([])
      await resolveCapabilities({ workspaceId: "ws-1", policySnapshotVersion: "" }, "trade.quote.generate")
      // registry-query 无写方法，此处断言只读调用且未触发任何写路径
      expect(mocks.contractFindFirst).toHaveBeenCalledTimes(1)
      expect(mocks.implFindMany).toHaveBeenCalledTimes(1)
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
