/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from "vitest"
import {
  registerContract,
  registerImplementation,
  upsertBinding,
  requestLifecycleTransition,
  revokeCapability,
  executeLifecycleTransition,
  RegistryServiceError,
  type GovernanceContext,
} from "../registry-service"
import { AuditWriteFailedError } from "../fail-closed-audit"

// ============================================================
// 合法样本（对齐契约 §3.2 / §3.3）
// ============================================================

const validContract = {
  capabilityId: "trade.quote.generate",
  contractVersion: "1.0.0",
  displayName: "报价生成",
  description: "生成报价草案",
  semanticOwner: { type: "orrix-pack", ownerId: "foreign-trade" },
  discovery: { domain: ["foreign-trade"], intentTags: ["quote"], caseTypes: [] },
  io: {
    inputSchemaRef: "schema://orrix/trade/QuoteRequest@1",
    outputSchemaRef: "schema://orrix/trade/QuoteDraft@1",
    maxInputBytes: 1024,
    maxOutputBytes: 1024,
  },
  evidence: { required: false, requiredEvidenceTypes: [], minCoverage: 0 },
  governance: {
    riskCeiling: "L2",
    sideEffect: "proposal",
    forbiddenDataClasses: ["CONFIDENTIAL", "RESTRICTED"],
    approvalRequired: false,
  },
  lifecycle: "draft",
}

const validImpl = {
  implementationId: "pack.foreign-trade.quote.generate.v1",
  capabilityId: "trade.quote.generate",
  contractVersionRange: "^1.0.0",
  implementationVersion: "1.0.0",
  owner: { type: "orrix-pack", ownerId: "foreign-trade", teamId: "team-ft" },
  scope: { workspaceId: null, packId: "foreign-trade", regions: [] },
  runtime: {
    kind: "orrix-core-skill",
    entryRef: "skill:generate-quotation",
    authRef: null,
    timeoutMs: 30000,
    maxRetries: 1,
    maxCostUsd: 1,
  },
  modelProfile: null,
  permissions: {
    allowedDataClasses: ["PUBLIC", "INTERNAL"],
    toolScopes: ["pricing.read"],
    externalWrite: false,
  },
  quality: {
    evaluationProfileRef: "eval://foreign-trade/quote-v1",
    minSchemaPassRate: 0.9,
    minEvidenceCoverage: 0.8,
    minPolicyComplianceRate: 1.0,
    maxHumanOverrideRate: 0.1,
  },
  fallback: { mode: "fallback", targets: [] },
  lifecycle: "draft",
}

const validBinding = {
  bindingId: "binding-1",
  workspaceId: "ws-1",
  implementationId: "pack.foreign-trade.quote.generate.v1",
  enabled: true,
  priority: 1,
  constraints: {
    maxRiskLevel: "L2",
    allowedCaseTypes: [],
    allowExternalWrite: false,
    approvalRequired: false,
    maxCostUsd: 1,
    maxLatencyMs: 5000,
  },
  effectiveFrom: "2026-08-13T00:00:00.000Z",
  effectiveTo: null,
  policySnapshotVersion: "snap-1",
}

const contractRow = {
  id: "contract-id-1",
  workspaceId: null,
  capabilityId: "trade.quote.generate",
  contractVersion: "1.0.0",
  payload: validContract,
  lifecycle: "draft",
  createdBy: "actor-1",
  createdAt: new Date(),
}

const implRow = {
  id: "impl-id-1",
  workspaceId: null,
  implementationId: "pack.foreign-trade.quote.generate.v1",
  capabilityId: "trade.quote.generate",
  contractVersionRange: "^1.0.0",
  implementationVersion: "1.0.0",
  ownerType: "orrix-pack",
  ownerId: "foreign-trade",
  payload: validImpl,
  lifecycle: "draft",
  createdBy: "actor-1",
  createdAt: new Date(),
}

const adminCtx: GovernanceContext = {
  workspaceId: "ws-1",
  actorId: "actor-1",
  role: "ADMIN",
  policySnapshotVersion: "snap-1",
}

// ============================================================
// Mock prisma（真实 fail-closed-audit 走 $transaction）
// ============================================================

const mocks = vi.hoisted(() => ({
  contractFindUnique: vi.fn(),
  contractFindFirst: vi.fn(),
  contractCreate: vi.fn(),
  implFindUnique: vi.fn(),
  implFindFirst: vi.fn(),
  implCreate: vi.fn(),
  implUpdate: vi.fn(),
  bindingFindUnique: vi.fn(),
  bindingCreate: vi.fn(),
  bindingUpdate: vi.fn(),
  auditEventCreate: vi.fn(),
  auditLogCreate: vi.fn(),
}))

vi.mock("@/lib/prisma", () => {
  const tx: any = {
    orrixCapabilityContract: {
      findUnique: (...a: any[]) => mocks.contractFindUnique(...a),
      findFirst: (...a: any[]) => mocks.contractFindFirst(...a),
      create: (...a: any[]) => mocks.contractCreate(...a),
    },
    orrixCapabilityImplementation: {
      findUnique: (...a: any[]) => mocks.implFindUnique(...a),
      findFirst: (...a: any[]) => mocks.implFindFirst(...a),
      create: (...a: any[]) => mocks.implCreate(...a),
      update: (...a: any[]) => mocks.implUpdate(...a),
    },
    orrixCapabilityPolicyBinding: {
      findUnique: (...a: any[]) => mocks.bindingFindUnique(...a),
      create: (...a: any[]) => mocks.bindingCreate(...a),
      update: (...a: any[]) => mocks.bindingUpdate(...a),
    },
    orrixCapabilityAuditEvent: {
      create: (...a: any[]) => mocks.auditEventCreate(...a),
    },
    auditLog: {
      create: (...a: any[]) => mocks.auditLogCreate(...a),
    },
  }
  return {
    prisma: {
      ...tx,
      $transaction: async (fn: any) => fn(tx),
    },
  }
})

const mockCreateApprovalCheckpoint = vi.hoisted(() => vi.fn())
vi.mock("@/lib/server/approval", () => ({
  createApprovalCheckpoint: (...a: any[]) => mockCreateApprovalCheckpoint(...a),
  PROPOSAL_APPROVAL_EXPIRY_MS: 72 * 60 * 60 * 1000,
}))

describe("Registry 写服务层（N1-2）", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.contractFindUnique.mockResolvedValue(null)
    mocks.contractFindFirst.mockResolvedValue(null)
    mocks.implFindUnique.mockResolvedValue(null)
    mocks.implFindFirst.mockResolvedValue(null)
    mocks.auditEventCreate.mockResolvedValue({ id: "ae-1" })
    mocks.auditLogCreate.mockResolvedValue({ id: "al-1" })
    mocks.contractCreate.mockResolvedValue(contractRow)
    mocks.implCreate.mockResolvedValue(implRow)
    mocks.implUpdate.mockResolvedValue(implRow)
    mocks.bindingCreate.mockResolvedValue({ id: "b-1" })
    mocks.bindingUpdate.mockResolvedValue({ id: "b-1" })
    mockCreateApprovalCheckpoint.mockResolvedValue({ checkpointId: "acp-1" })
  })

  describe("registerContract", () => {
    it("合法注册通过，返回 contractId 且写审计", async () => {
      const result = await registerContract(adminCtx, validContract)
      expect(result.contractId).toBe("trade.quote.generate")
      expect(mocks.contractCreate).toHaveBeenCalledTimes(1)
      expect(mocks.auditEventCreate).toHaveBeenCalledTimes(1)
      expect(mocks.auditLogCreate).toHaveBeenCalledTimes(1)
    })

    it("缺字段 → 400 且零写入零审计", async () => {
      await expect(registerContract(adminCtx, { capabilityId: "x" })).rejects.toMatchObject({
        code: "CAPABILITY_VALIDATION_FAILED",
        httpStatus: 400,
      })
      expect(mocks.contractCreate).not.toHaveBeenCalled()
      expect(mocks.auditEventCreate).not.toHaveBeenCalled()
    })

    it("非法 capabilityId → 422 守卫拒绝", async () => {
      await expect(
        registerContract(adminCtx, { ...validContract, capabilityId: "QuoteAgent" }),
      ).rejects.toMatchObject({ code: "CAPABILITY_GUARD_REJECTED", httpStatus: 422 })
    })

    it("非 draft 初始注册 → 422", async () => {
      await expect(
        registerContract(adminCtx, { ...validContract, lifecycle: "active" }),
      ).rejects.toMatchObject({ code: "CAPABILITY_GUARD_REJECTED", httpStatus: 422 })
    })

    it("幂等：重复注册返回原 contractId，不重复写/审计", async () => {
      mocks.contractFindFirst.mockResolvedValue(contractRow)
      const result = await registerContract(adminCtx, validContract)
      expect(result.contractId).toBe("trade.quote.generate")
      expect(mocks.contractCreate).not.toHaveBeenCalled()
      expect(mocks.auditEventCreate).not.toHaveBeenCalled()
    })

    it("并发唯一约束冲突（P2002）→ 幂等成功而非 500（N1-R2）", async () => {
      mocks.contractCreate.mockRejectedValue({ code: "P2002" })
      const result = await registerContract(adminCtx, validContract)
      expect(result.contractId).toBe("trade.quote.generate")
      expect(mocks.auditEventCreate).not.toHaveBeenCalled()
      expect(mocks.auditLogCreate).not.toHaveBeenCalled()
    })

    it("非 admin 角色 → 403", async () => {
      await expect(
        registerContract({ ...adminCtx, role: "MEMBER" }, validContract),
      ).rejects.toMatchObject({ code: "CAPABILITY_FORBIDDEN", httpStatus: 403 })
    })

    it("审计写入失败 → 500 AUDIT_WRITE_FAILED（fail-closed）", async () => {
      mocks.auditEventCreate.mockRejectedValue(new Error("db down"))
      await expect(registerContract(adminCtx, validContract)).rejects.toMatchObject({
        code: "AUDIT_WRITE_FAILED",
        httpStatus: 500,
      })
      // 业务写入已执行（事务内），但整体失败
      expect(mocks.contractCreate).toHaveBeenCalledTimes(1)
    })
  })

  describe("registerImplementation", () => {
    beforeEach(() => {
      mocks.contractFindFirst.mockResolvedValue(contractRow)
    })

    it("合法注册通过，返回 implementationId", async () => {
      const result = await registerImplementation(adminCtx, validImpl)
      expect(result.implementationId).toBe("pack.foreign-trade.quote.generate.v1")
      expect(mocks.implCreate).toHaveBeenCalledTimes(1)
      expect(mocks.auditEventCreate).toHaveBeenCalledTimes(1)
    })

    it("并发唯一约束冲突（P2002）→ 幂等成功而非 500（N1-R2）", async () => {
      mocks.implCreate.mockRejectedValue({ code: "P2002" })
      const result = await registerImplementation(adminCtx, validImpl)
      expect(result.implementationId).toBe("pack.foreign-trade.quote.generate.v1")
      expect(mocks.auditEventCreate).not.toHaveBeenCalled()
      expect(mocks.auditLogCreate).not.toHaveBeenCalled()
    })

    it("契约不存在 → 404", async () => {
      mocks.contractFindFirst.mockResolvedValue(null)
      await expect(registerImplementation(adminCtx, validImpl)).rejects.toMatchObject({
        code: "CAPABILITY_NOT_FOUND",
        httpStatus: 404,
      })
    })

    it("权限超 Contract（externalWrite 突破 proposal 副作用）→ 422", async () => {
      await expect(
        registerImplementation(adminCtx, {
          ...validImpl,
          permissions: { ...validImpl.permissions, externalWrite: true },
        }),
      ).rejects.toMatchObject({ code: "CAPABILITY_GUARD_REJECTED", httpStatus: 422 })
    })

    it("contract range 不匹配 → 422", async () => {
      await expect(
        registerImplementation(adminCtx, { ...validImpl, contractVersionRange: "^2.0.0" }),
      ).rejects.toMatchObject({ code: "CAPABILITY_GUARD_REJECTED", httpStatus: 422 })
    })

    it("tenant-private workspaceId 不等于 ctx → 422", async () => {
      await expect(
        registerImplementation(adminCtx, {
          ...validImpl,
          owner: { ...validImpl.owner, type: "tenant-private" },
          scope: { ...validImpl.scope, workspaceId: "other-ws" },
        }),
      ).rejects.toMatchObject({ code: "CAPABILITY_GUARD_REJECTED", httpStatus: 422 })
    })
  })

  describe("upsertBinding", () => {
    beforeEach(() => {
      mocks.implFindFirst.mockResolvedValue(implRow)
      mocks.contractFindFirst.mockResolvedValue(contractRow)
    })

    it("合法 binding 通过", async () => {
      const result = await upsertBinding(adminCtx, implRow.implementationId, validBinding)
      expect(result.bindingId).toContain("ws-1")
      expect(mocks.bindingCreate).toHaveBeenCalledTimes(1)
      expect(mocks.auditEventCreate).toHaveBeenCalledTimes(1)
    })

    it("Binding 放宽外部写 → 422", async () => {
      await expect(
        upsertBinding(adminCtx, implRow.implementationId, {
          ...validBinding,
          constraints: { ...validBinding.constraints, allowExternalWrite: true },
        }),
      ).rejects.toMatchObject({ code: "CAPABILITY_GUARD_REJECTED", httpStatus: 422 })
    })

    it("Binding 跨 workspace → 422", async () => {
      await expect(
        upsertBinding(adminCtx, implRow.implementationId, {
          ...validBinding,
          workspaceId: "other-ws",
        }),
      ).rejects.toMatchObject({ code: "CAPABILITY_GUARD_REJECTED", httpStatus: 422 })
    })
  })

  describe("requestLifecycleTransition", () => {
    beforeEach(() => {
      mocks.implFindFirst.mockResolvedValue(implRow)
      mocks.contractFindFirst.mockResolvedValue(contractRow)
    })

    it("draft→shadow 创建审批单，返回 approvalId，状态不变", async () => {
      const result = await requestLifecycleTransition(
        adminCtx,
        implRow.implementationId,
        "shadow",
      )
      expect(result).toEqual({ approvalId: "acp-1" })
      expect(mockCreateApprovalCheckpoint).toHaveBeenCalledTimes(1)
      expect(mocks.implUpdate).not.toHaveBeenCalled()
      expect(mocks.auditEventCreate).toHaveBeenCalledTimes(1)
    })

    it("非法转换（draft→active）→ 422", async () => {
      await expect(
        requestLifecycleTransition(adminCtx, implRow.implementationId, "active"),
      ).rejects.toMatchObject({ code: "CAPABILITY_GUARD_REJECTED", httpStatus: 422 })
    })

    it("target=revoked → 422（提示用 revokeCapability）", async () => {
      await expect(
        requestLifecycleTransition(adminCtx, implRow.implementationId, "revoked"),
      ).rejects.toMatchObject({ code: "CAPABILITY_GUARD_REJECTED", httpStatus: 422 })
    })

    it("revoked→draft 缺复盘信息 → 422", async () => {
      mocks.implFindFirst.mockResolvedValue({ ...implRow, lifecycle: "revoked" })
      await expect(
        requestLifecycleTransition(adminCtx, implRow.implementationId, "draft"),
      ).rejects.toMatchObject({ code: "CAPABILITY_GUARD_REJECTED", httpStatus: 422 })
    })
  })

  describe("revokeCapability", () => {
    beforeEach(() => {
      mocks.implFindFirst.mockResolvedValue(implRow)
    })

    it("立即生效：更新 lifecycle=revoked 并写审计", async () => {
      await revokeCapability(adminCtx, implRow.implementationId, "质量事故")
      expect(mocks.implUpdate).toHaveBeenCalledTimes(1)
      expect(mocks.auditEventCreate).toHaveBeenCalledTimes(1)
      const updateArg = mocks.implUpdate.mock.calls[0][0]
      expect(updateArg.data.lifecycle).toBe("revoked")
      expect(updateArg.data.payload.lifecycle).toBe("revoked")
    })

    it("reason 为空 → 400", async () => {
      await expect(
        revokeCapability(adminCtx, implRow.implementationId, ""),
      ).rejects.toMatchObject({ code: "CAPABILITY_VALIDATION_FAILED", httpStatus: 400 })
    })
  })

  describe("executeLifecycleTransition", () => {
    it("审批通过后执行状态迁移并写审计", async () => {
      mocks.implFindFirst.mockResolvedValue(implRow)
      await executeLifecycleTransition(adminCtx, implRow.implementationId, "shadow")
      expect(mocks.implUpdate).toHaveBeenCalledTimes(1)
      expect(mocks.auditEventCreate).toHaveBeenCalledTimes(1)
      const updateArg = mocks.implUpdate.mock.calls[0][0]
      expect(updateArg.data.payload.lifecycle).toBe("shadow")
    })

    it("非法转换 → 422", async () => {
      mocks.implFindFirst.mockResolvedValue(implRow)
      await expect(
        executeLifecycleTransition(adminCtx, implRow.implementationId, "active"),
      ).rejects.toMatchObject({ code: "CAPABILITY_GUARD_REJECTED", httpStatus: 422 })
    })
  })
})
