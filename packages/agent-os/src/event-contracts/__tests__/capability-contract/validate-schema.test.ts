import { describe, it, expect } from "vitest"
import {
  validateCapabilityContract,
  validateCapabilityImplementation,
  validatePolicyBinding,
  type CapabilityContractV1,
  type CapabilityImplementationV1,
  type CapabilityPolicyBindingV1,
} from "../../capability-contract"

function makeContract(overrides: Partial<CapabilityContractV1> = {}): CapabilityContractV1 {
  return {
    capabilityId: "trade.quote.generate",
    contractVersion: "1.0.0",
    displayName: "报价生成",
    description: "生成报价草稿",
    semanticOwner: { type: "orrix-pack", ownerId: "foreign-trade" },
    discovery: { domain: ["foreign-trade"], intentTags: ["quote"], caseTypes: [] },
    io: {
      inputSchemaRef: "schema://orrix/trade/QuoteRequest@1",
      outputSchemaRef: "schema://orrix/trade/QuoteDraft@1",
      maxInputBytes: 1024,
      maxOutputBytes: 2048,
    },
    evidence: { required: false, requiredEvidenceTypes: [], minCoverage: 0 },
    governance: {
      riskCeiling: "L2",
      sideEffect: "proposal",
      forbiddenDataClasses: ["CONFIDENTIAL", "RESTRICTED"],
      approvalRequired: false,
    },
    lifecycle: "draft",
    ...overrides,
  }
}

function makeImpl(overrides: Partial<CapabilityImplementationV1> = {}): CapabilityImplementationV1 {
  return {
    implementationId: "pack.foreign-trade.quote.generate.v1",
    capabilityId: "trade.quote.generate",
    contractVersionRange: "^1.0.0",
    implementationVersion: "1.0.0",
    owner: { type: "orrix-pack", ownerId: "foreign-trade", teamId: "team-1" },
    scope: { workspaceId: null, packId: "foreign-trade", regions: [] },
    runtime: {
      kind: "orrix-core-skill",
      entryRef: "skill://quote",
      authRef: "secretRef:quote-key",
      timeoutMs: 30000,
      maxRetries: 3,
      maxCostUsd: 1.0,
    },
    modelProfile: null,
    permissions: {
      allowedDataClasses: ["PUBLIC", "INTERNAL"],
      toolScopes: ["catalog.read"],
      externalWrite: false,
    },
    quality: {
      evaluationProfileRef: "eval://foreign-trade/quote-v1",
      minSchemaPassRate: 0.9,
      minEvidenceCoverage: 0.8,
      minPolicyComplianceRate: 1.0,
      maxHumanOverrideRate: 0.1,
    },
    fallback: { mode: "fallback", targets: ["pack.foreign-trade.quote.generate.v0"] },
    lifecycle: "shadow",
    ...overrides,
  }
}

function makeBinding(overrides: Partial<CapabilityPolicyBindingV1> = {}): CapabilityPolicyBindingV1 {
  return {
    bindingId: "bind-1",
    workspaceId: "ws-1",
    implementationId: "pack.foreign-trade.quote.generate.v1",
    enabled: true,
    priority: 10,
    constraints: {
      maxRiskLevel: "L2",
      allowedCaseTypes: ["quote"],
      allowExternalWrite: false,
      approvalRequired: true,
      maxCostUsd: 5.0,
      maxLatencyMs: 5000,
    },
    effectiveFrom: "2026-08-13T00:00:00Z",
    effectiveTo: null,
    policySnapshotVersion: "snap-1",
    ...overrides,
  }
}

describe("validateCapabilityContract 合法样本（≥20）", () => {
  const lifecycles = ["draft", "shadow", "canary", "active", "deprecated", "revoked"] as const
  const sideEffects = ["none", "proposal", "external-write", "irreversible"] as const
  const riskCeilings = ["L1", "L2", "L3", "L4"] as const

  it.each(lifecycles.map((l) => [`lifecycle=${l}`, l]))("%s", (_label, l) => {
    expect(validateCapabilityContract(makeContract({ lifecycle: l })).ok).toBe(true)
  })

  it.each(sideEffects.map((s) => [`sideEffect=${s}`, s]))("%s", (_label, s) => {
    expect(
      validateCapabilityContract(makeContract({ governance: { ...makeContract().governance, sideEffect: s } })).ok,
    ).toBe(true)
  })

  it.each(riskCeilings.map((r) => [`riskCeiling=${r}`, r]))("%s", (_label, r) => {
    expect(
      validateCapabilityContract(
        makeContract({ governance: { ...makeContract().governance, riskCeiling: r } }),
      ).ok,
    ).toBe(true)
  })

  it("空 discovery.caseTypes（通用能力）合法", () => {
    expect(
      validateCapabilityContract(makeContract({ discovery: { domain: [], intentTags: [], caseTypes: [] } })).ok,
    ).toBe(true)
  })

  it("platform 语义所有者合法", () => {
    expect(
      validateCapabilityContract(makeContract({ semanticOwner: { type: "platform", ownerId: "platform" } })).ok,
    ).toBe(true)
  })

  it("evidence.required=true 且带证据类型合法", () => {
    expect(
      validateCapabilityContract(
        makeContract({ evidence: { required: true, requiredEvidenceTypes: ["product-specification"], minCoverage: 1 } }),
      ).ok,
    ).toBe(true)
  })
})

describe("validateCapabilityImplementation / validatePolicyBinding 合法样本（≥20）", () => {
  const kinds = ["orrix-core-skill", "orrix-core-workflow", "model-prompt", "edge-adapter-ref"] as const

  it.each(kinds.map((k) => [`kind=${k}`, k]))("%s", (_label, k) => {
    expect(validateCapabilityImplementation(makeImpl({ runtime: { ...makeImpl().runtime, kind: k } })).ok).toBe(true)
  })

  it("owner.type=platform 合法", () => {
    expect(validateCapabilityImplementation(makeImpl({ owner: { type: "platform", ownerId: "platform", teamId: "t" } })).ok).toBe(true)
  })

  it("owner.type=tenant-private 且带 workspaceId 合法", () => {
    expect(
      validateCapabilityImplementation(
        makeImpl({
          owner: { type: "tenant-private", ownerId: "tenant-1", teamId: "t" },
          scope: { workspaceId: "ws-1", packId: null, regions: [] },
        }),
      ).ok,
    ).toBe(true)
  })

  it("modelProfile 非空合法", () => {
    expect(
      validateCapabilityImplementation(
        makeImpl({ modelProfile: { providerAllowlist: ["deepseek"], modelRefs: ["deepseek-chat"], promptVersion: "v1" } }),
      ).ok,
    ).toBe(true)
  })

  it("authRef=env: 形式合法", () => {
    expect(validateCapabilityImplementation(makeImpl({ runtime: { ...makeImpl().runtime, authRef: "env:API_KEY" } })).ok).toBe(true)
  })

  it("authRef=null 合法", () => {
    expect(validateCapabilityImplementation(makeImpl({ runtime: { ...makeImpl().runtime, authRef: null } })).ok).toBe(true)
  })

  it("fallback.mode=escalate-human 合法", () => {
    expect(validateCapabilityImplementation(makeImpl({ fallback: { mode: "escalate-human", targets: [] } })).ok).toBe(true)
  })

  it("policyBinding 合法", () => {
    expect(validatePolicyBinding(makeBinding()).ok).toBe(true)
  })

  it("policyBinding enabled=false 合法", () => {
    expect(validatePolicyBinding(makeBinding({ enabled: false })).ok).toBe(true)
  })
})

describe("必填字段缺失 / 枚举越界 / 字节上限 / secretRef（≥20 负例）", () => {
  it("contract 缺 capabilityId 拒绝", () => {
    const r = validateCapabilityContract(makeContract({ capabilityId: "" }))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors.some((e) => e.path === "capabilityId")).toBe(true)
  })

  it("contract contractVersion 非 semver 拒绝", () => {
    expect(validateCapabilityContract(makeContract({ contractVersion: "1.0" })).ok).toBe(false)
  })

  it("contract 缺 semanticOwner 拒绝", () => {
    const broken = makeContract() as Record<string, unknown>
    delete broken.semanticOwner
    expect(validateCapabilityContract(broken).ok).toBe(false)
  })

  it("contract semanticOwner.type 越界拒绝", () => {
    expect(
      validateCapabilityContract(makeContract({ semanticOwner: { type: "tenant-private" as never, ownerId: "x" } })).ok,
    ).toBe(false)
  })

  it("contract io.maxInputBytes=0 拒绝", () => {
    expect(validateCapabilityContract(makeContract({ io: { ...makeContract().io, maxInputBytes: 0 } })).ok).toBe(false)
  })

  it("contract io.maxOutputBytes 为负拒绝", () => {
    expect(validateCapabilityContract(makeContract({ io: { ...makeContract().io, maxOutputBytes: -1 } })).ok).toBe(false)
  })

  it("contract evidence.minCoverage>1 拒绝", () => {
    expect(validateCapabilityContract(makeContract({ evidence: { required: false, requiredEvidenceTypes: [], minCoverage: 1.5 } })).ok).toBe(false)
  })

  it("contract governance.riskCeiling 越界拒绝", () => {
    expect(validateCapabilityContract(makeContract({ governance: { ...makeContract().governance, riskCeiling: "L5" as never } })).ok).toBe(false)
  })

  it("contract governance.sideEffect 越界拒绝", () => {
    expect(validateCapabilityContract(makeContract({ governance: { ...makeContract().governance, sideEffect: "destructive" as never } })).ok).toBe(false)
  })

  it("contract forbiddenDataClasses 含非法分级 SECRET 拒绝", () => {
    expect(
      validateCapabilityContract(makeContract({ governance: { ...makeContract().governance, forbiddenDataClasses: ["SECRET"] as never } })).ok,
    ).toBe(false)
  })

  it("contract lifecycle 越界拒绝", () => {
    expect(validateCapabilityContract(makeContract({ lifecycle: "yanked" as never })).ok).toBe(false)
  })

  it("impl 缺 implementationId 拒绝", () => {
    expect(validateCapabilityImplementation(makeImpl({ implementationId: "" })).ok).toBe(false)
  })

  it("impl implementationVersion 非 semver 拒绝", () => {
    expect(validateCapabilityImplementation(makeImpl({ implementationVersion: "v1" })).ok).toBe(false)
  })

  it("impl owner.type 越界拒绝", () => {
    expect(validateCapabilityImplementation(makeImpl({ owner: { type: "pack" as never, ownerId: "x", teamId: "t" } })).ok).toBe(false)
  })

  it("impl runtime.kind 越界拒绝", () => {
    expect(validateCapabilityImplementation(makeImpl({ runtime: { ...makeImpl().runtime, kind: "native-binary" as never } })).ok).toBe(false)
  })

  it("impl timeoutMs=0 拒绝", () => {
    expect(validateCapabilityImplementation(makeImpl({ runtime: { ...makeImpl().runtime, timeoutMs: 0 } })).ok).toBe(false)
  })

  it("impl permissions.allowedDataClasses 含非法分级拒绝", () => {
    expect(
      validateCapabilityImplementation(makeImpl({ permissions: { allowedDataClasses: ["SECRET"] as never, toolScopes: [], externalWrite: false } })).ok,
    ).toBe(false)
  })

  it("impl quality.minSchemaPassRate>1 拒绝", () => {
    expect(
      validateCapabilityImplementation(makeImpl({ quality: { ...makeImpl().quality, minSchemaPassRate: 2 } })).ok,
    ).toBe(false)
  })

  it("impl fallback.mode 越界拒绝", () => {
    expect(validateCapabilityImplementation(makeImpl({ fallback: { mode: "weighted" as never, targets: [] } })).ok).toBe(false)
  })

  it("impl tenant-private 且 workspaceId=null 拒绝", () => {
    expect(
      validateCapabilityImplementation(
        makeImpl({ owner: { type: "tenant-private", ownerId: "tenant-1", teamId: "t" }, scope: { workspaceId: null, packId: null, regions: [] } }),
      ).ok,
    ).toBe(false)
  })

  it("binding 缺 workspaceId 拒绝", () => {
    expect(validatePolicyBinding(makeBinding({ workspaceId: "" })).ok).toBe(false)
  })

  it("binding constraints.maxRiskLevel 越界拒绝", () => {
    expect(validatePolicyBinding(makeBinding({ constraints: { ...makeBinding().constraints, maxRiskLevel: "L0" as never } })).ok).toBe(false)
  })

  it("binding constraints.maxLatencyMs=0 拒绝", () => {
    expect(validatePolicyBinding(makeBinding({ constraints: { ...makeBinding().constraints, maxLatencyMs: 0 } })).ok).toBe(false)
  })

  it("binding 缺 policySnapshotVersion 拒绝", () => {
    expect(validatePolicyBinding(makeBinding({ policySnapshotVersion: "" })).ok).toBe(false)
  })

  // secretRef 格式：拒绝明文模式负例 ≥3
  it("impl authRef 明文 password 拒绝", () => {
    expect(
      validateCapabilityImplementation(makeImpl({ runtime: { ...makeImpl().runtime, authRef: "password123" } })).ok,
    ).toBe(false)
  })

  it("impl authRef 明文 sk- 拒绝", () => {
    expect(
      validateCapabilityImplementation(makeImpl({ runtime: { ...makeImpl().runtime, authRef: "sk-abc123" } })).ok,
    ).toBe(false)
  })

  it("impl authRef 明文 Bearer token 拒绝", () => {
    expect(
      validateCapabilityImplementation(makeImpl({ runtime: { ...makeImpl().runtime, authRef: "Bearer token" } })).ok,
    ).toBe(false)
  })
})
