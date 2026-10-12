/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { GET, POST } from "../route"
import { POST as resolvePOST } from "../resolve/route"
import { POST as lifecyclePOST } from "../[id]/lifecycle/route"
import { POST as revokePOST } from "../[id]/revoke/route"

// ============================================================
// mock：auth / logger / workspace（保留 hasMinRole 真实实现）
// ============================================================
vi.mock("@/lib/auth", () => ({
  auth: vi.fn(() => Promise.resolve({ user: { id: "u-1", email: "a@x.com" } })),
}))
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const wsMock = vi.hoisted(() => ({ buildWorkspaceContext: vi.fn() }))
vi.mock("@/lib/workspace", async () => {
  const actual = await vi.importActual<typeof import("@/lib/workspace-roles")>("@/lib/workspace-roles")
  return {
    ...actual,
    buildWorkspaceContext: (...a: any[]) => wsMock.buildWorkspaceContext(...a),
    ForbiddenError: class extends Error {},
  }
})

const mocks = vi.hoisted(() => ({
  contractFindFirst: vi.fn(),
  contractFindMany: vi.fn(),
  contractCreate: vi.fn(),
  implFindFirst: vi.fn(),
  implFindMany: vi.fn(),
  implCreate: vi.fn(),
  implUpdate: vi.fn(),
  statusFindFirst: vi.fn(),
  statusFindMany: vi.fn(),
  auditEventCreate: vi.fn(),
  auditLogCreate: vi.fn(),
  getPolicySnapshot: vi.fn(),
  createApprovalCheckpoint: vi.fn(),
}))

vi.mock("@/lib/prisma", () => {
  const tx: any = {
    orrixCapabilityContract: {
      findFirst: (...a: any[]) => mocks.contractFindFirst(...a),
      findMany: (...a: any[]) => mocks.contractFindMany(...a),
      create: (...a: any[]) => mocks.contractCreate(...a),
    },
    orrixCapabilityImplementation: {
      findFirst: (...a: any[]) => mocks.implFindFirst(...a),
      findMany: (...a: any[]) => mocks.implFindMany(...a),
      create: (...a: any[]) => mocks.implCreate(...a),
      update: (...a: any[]) => mocks.implUpdate(...a),
    },
    orrixCapabilityRuntimeStatus: {
      findFirst: (...a: any[]) => mocks.statusFindFirst(...a),
      findMany: (...a: any[]) => mocks.statusFindMany(...a),
    },
    orrixCapabilityAuditEvent: { create: (...a: any[]) => mocks.auditEventCreate(...a) },
    auditLog: { create: (...a: any[]) => mocks.auditLogCreate(...a) },
  }
  return { prisma: { ...tx, $transaction: async (fn: any) => fn(tx) } }
})
vi.mock("@/lib/server/policy-snapshot-service", () => ({
  getWorkspaceActivePolicySnapshotVersion: (...a: any[]) => mocks.getPolicySnapshot(...a),
  tryGetWorkspaceActivePolicySnapshotVersion: (...a: any[]) => mocks.getPolicySnapshot(...a),
}))
vi.mock("@/lib/server/approval", () => ({
  createApprovalCheckpoint: (...a: any[]) => mocks.createApprovalCheckpoint(...a),
  PROPOSAL_APPROVAL_EXPIRY_MS: 72 * 60 * 60 * 1000,
}))

const validContract = {
  capabilityId: "trade.quote.generate",
  contractVersion: "1.0.0",
  displayName: "报价生成",
  description: "生成报价草案",
  semanticOwner: { type: "orrix-pack", ownerId: "foreign-trade" },
  discovery: { domain: ["foreign-trade"], intentTags: ["quote"], caseTypes: [] },
  io: { inputSchemaRef: "schema://x@1", outputSchemaRef: "schema://y@1", maxInputBytes: 1024, maxOutputBytes: 1024 },
  evidence: { required: false, requiredEvidenceTypes: [], minCoverage: 0 },
  governance: { riskCeiling: "L2", sideEffect: "proposal", forbiddenDataClasses: ["CONFIDENTIAL"], approvalRequired: false },
  lifecycle: "draft",
}

function req(method: string, body?: any, path = "http://localhost/api/v2/capabilities") {
  return new Request(path, {
    method,
    headers: { "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  })
}

describe("/api/v2/capabilities 路由集成测试", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    wsMock.buildWorkspaceContext.mockResolvedValue({ workspaceId: "default", role: "ADMIN", userId: "u-1" })
    mocks.contractFindFirst.mockResolvedValue(null)
    mocks.contractFindMany.mockResolvedValue([])
    mocks.contractCreate.mockResolvedValue({ id: "c-1" })
    mocks.implFindFirst.mockResolvedValue(null)
    mocks.implFindMany.mockResolvedValue([])
    mocks.implCreate.mockResolvedValue({ id: "i-1" })
    mocks.implUpdate.mockResolvedValue({ id: "i-1" })
    mocks.statusFindFirst.mockResolvedValue(null)
    mocks.statusFindMany.mockResolvedValue([])
    mocks.auditEventCreate.mockResolvedValue({ id: "ae-1" })
    mocks.auditLogCreate.mockResolvedValue({ id: "al-1" })
    mocks.getPolicySnapshot.mockResolvedValue("snap-1")
    mocks.createApprovalCheckpoint.mockResolvedValue({ checkpointId: "acp-1" })
  })

  it("GET 发现查询 → 200", async () => {
    const res = await GET(req("GET"))
    expect(res.status).toBe(200)
    expect((await res.json()).success).toBe(true)
  })

  it("POST 注册 contract → 200", async () => {
    const res = await POST(req("POST", { kind: "contract", ...validContract }))
    expect(res.status).toBe(200)
    expect((await res.json()).data.contractId).toBe("trade.quote.generate")
    expect(mocks.contractCreate).toHaveBeenCalledTimes(1)
    expect(mocks.auditEventCreate).toHaveBeenCalledTimes(1)
  })

  it("POST 缺 kind → 400", async () => {
    const res = await POST(req("POST", { ...validContract }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe("CAPABILITY_VALIDATION_FAILED")
  })

  it("POST 非 admin 角色 → 403", async () => {
    wsMock.buildWorkspaceContext.mockResolvedValueOnce({ workspaceId: "default", role: "VIEWER", userId: "u-1" })
    const res = await POST(req("POST", { kind: "contract", ...validContract }))
    expect(res.status).toBe(403)
    expect(mocks.contractCreate).not.toHaveBeenCalled()
  })

  it("POST 非法 capabilityId → 422", async () => {
    const res = await POST(req("POST", { kind: "contract", ...validContract, capabilityId: "QuoteAgent" }))
    expect(res.status).toBe(422)
    expect((await res.json()).error).toBe("CAPABILITY_GUARD_REJECTED")
  })

  it("resolve 只读预览 → 200 且 selected null", async () => {
    mocks.contractFindFirst.mockResolvedValue({ capabilityId: "trade.quote.generate", lifecycle: "draft", payload: validContract })
    const res = await resolvePOST(req("POST", { capabilityId: "trade.quote.generate" }, "http://localhost/api/v2/capabilities/resolve"))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data.selected).toBeNull()
  })

  it("resolve 含 eligible 候选 → 返回 score + selected（N2-3）", async () => {
    const fullImpl = {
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
      lifecycle: "active",
    }
    mocks.contractFindFirst.mockResolvedValue({ capabilityId: "trade.quote.generate", lifecycle: "active", payload: validContract })
    mocks.implFindMany.mockResolvedValue([
      { implementationId: "pack.foreign-trade.quote.generate.v1", capabilityId: "trade.quote.generate", lifecycle: "active", payload: fullImpl },
    ])
    const res = await resolvePOST(req("POST", { capabilityId: "trade.quote.generate", hints: ["quote"] }, "http://localhost/api/v2/capabilities/resolve"))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data.selected).not.toBeNull()
    expect(body.data.candidates[0].score).not.toBeNull()
    expect(body.data.candidates[0].scoreBreakdown).not.toBeNull()
    expect(mocks.auditEventCreate).toHaveBeenCalled()
  })

  it("lifecycle 转换请求 → 200 返回审批单", async () => {
    mocks.implFindFirst.mockResolvedValue({
      id: "i-1", implementationId: "pack.foreign-trade.quote.generate.v1", capabilityId: "trade.quote.generate",
      lifecycle: "draft", payload: { capabilityId: "trade.quote.generate" },
    })
    mocks.contractFindFirst.mockResolvedValue({ capabilityId: "trade.quote.generate", lifecycle: "draft", payload: validContract })
    const res = await lifecyclePOST(
      req("POST", { target: "shadow" }, "http://localhost/api/v2/capabilities/x/lifecycle"),
      { params: Promise.resolve({ id: "pack.foreign-trade.quote.generate.v1" }) },
    )
    expect(res.status).toBe(200)
    expect((await res.json()).data.approvalId).toBe("acp-1")
  })

  it("lifecycle 非法转换 → 422", async () => {
    mocks.implFindFirst.mockResolvedValue({
      id: "i-1", implementationId: "pack.foreign-trade.quote.generate.v1", capabilityId: "trade.quote.generate",
      lifecycle: "draft", payload: { capabilityId: "trade.quote.generate" },
    })
    const res = await lifecyclePOST(
      req("POST", { target: "active" }, "http://localhost/api/v2/capabilities/x/lifecycle"),
      { params: Promise.resolve({ id: "pack.foreign-trade.quote.generate.v1" }) },
    )
    expect(res.status).toBe(422)
    expect((await res.json()).error).toBe("CAPABILITY_GUARD_REJECTED")
  })

  it("revoke 路由：立即撤销 → 200 且写审计（N1-R1）", async () => {
    mocks.implFindFirst.mockResolvedValue({
      id: "i-1", implementationId: "pack.foreign-trade.quote.generate.v1", capabilityId: "trade.quote.generate",
      lifecycle: "active", payload: { capabilityId: "trade.quote.generate" },
    })
    const res = await revokePOST(
      req("POST", { reason: "质量事故" }, "http://localhost/api/v2/capabilities/x/revoke"),
      { params: Promise.resolve({ id: "pack.foreign-trade.quote.generate.v1" }) },
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data.lifecycle).toBe("revoked")
    expect(mocks.implUpdate).toHaveBeenCalledTimes(1)
    expect(mocks.auditEventCreate).toHaveBeenCalledTimes(1)
  })

  it("revoke 路由：缺 reason → 400 零写入", async () => {
    const res = await revokePOST(
      req("POST", {}, "http://localhost/api/v2/capabilities/x/revoke"),
      { params: Promise.resolve({ id: "pack.foreign-trade.quote.generate.v1" }) },
    )
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe("CAPABILITY_VALIDATION_FAILED")
    expect(mocks.implUpdate).not.toHaveBeenCalled()
  })
})
