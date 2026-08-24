import { describe, it, expect } from "vitest"
import {
  assertImplementationWithinContract,
  CapabilityContractError,
  type CapabilityContractV1,
  type CapabilityImplementationV1,
  type DataClass,
  type SideEffect,
} from "../../capability-contract"

function makeContract(opts: { forbiddenDataClasses?: DataClass[]; sideEffect?: SideEffect } = {}): CapabilityContractV1 {
  return {
    capabilityId: "trade.quote.generate",
    contractVersion: "1.0.0",
    displayName: "报价生成",
    description: "",
    semanticOwner: { type: "orrix-pack", ownerId: "foreign-trade" },
    discovery: { domain: [], intentTags: [], caseTypes: [] },
    io: { inputSchemaRef: "schema://a", outputSchemaRef: "schema://b", maxInputBytes: 1, maxOutputBytes: 1 },
    evidence: { required: false, requiredEvidenceTypes: [], minCoverage: 0 },
    governance: {
      riskCeiling: "L2",
      sideEffect: opts.sideEffect ?? "none",
      forbiddenDataClasses: opts.forbiddenDataClasses ?? ["CONFIDENTIAL", "RESTRICTED"],
      approvalRequired: false,
    },
    lifecycle: "active",
  }
}

function makeImpl(allowedDataClasses: unknown[], externalWrite = false): CapabilityImplementationV1 {
  return {
    implementationId: "pack.foreign-trade.quote.generate.v1",
    capabilityId: "trade.quote.generate",
    contractVersionRange: "^1.0.0",
    implementationVersion: "1.0.0",
    owner: { type: "orrix-pack", ownerId: "foreign-trade", teamId: "t" },
    scope: { workspaceId: null, packId: "foreign-trade", regions: [] },
    runtime: { kind: "orrix-core-skill", entryRef: "skill://q", authRef: null, timeoutMs: 1, maxRetries: 0, maxCostUsd: 0 },
    modelProfile: null,
    permissions: { allowedDataClasses: allowedDataClasses as DataClass[], toolScopes: [], externalWrite },
    quality: {
      evaluationProfileRef: "eval://x",
      minSchemaPassRate: 0.9,
      minEvidenceCoverage: 0.8,
      minPolicyComplianceRate: 1.0,
      maxHumanOverrideRate: 0.1,
    },
    fallback: { mode: "fallback", targets: [] },
    lifecycle: "shadow",
  }
}

describe("权限超集拒绝（≥3）", () => {
  it("allowedDataClasses 含契约禁止的 CONFIDENTIAL 拒绝", () => {
    expect(() => assertImplementationWithinContract(makeContract(), makeImpl(["CONFIDENTIAL"]))).toThrow(
      CapabilityContractError,
    )
  })

  it("allowedDataClasses 含契约禁止的 RESTRICTED 拒绝", () => {
    expect(() => assertImplementationWithinContract(makeContract(), makeImpl(["RESTRICTED"]))).toThrow(
      CapabilityContractError,
    )
  })

  it("allowedDataClasses 超集（含多个禁止分级）拒绝", () => {
    expect(() =>
      assertImplementationWithinContract(makeContract(), makeImpl(["PUBLIC", "CONFIDENTIAL", "RESTRICTED"])),
    ).toThrow(CapabilityContractError)
  })
})

describe("数据分级越界拒绝（≥3）", () => {
  it("含非法分级 SECRET 拒绝", () => {
    expect(() => assertImplementationWithinContract(makeContract(), makeImpl(["SECRET"]))).toThrow(
      CapabilityContractError,
    )
  })

  it("含非法分级 TOP_SECRET 拒绝", () => {
    expect(() => assertImplementationWithinContract(makeContract(), makeImpl(["TOP_SECRET"]))).toThrow(
      CapabilityContractError,
    )
  })

  it("合法分级混入未知值拒绝", () => {
    expect(() => assertImplementationWithinContract(makeContract(), makeImpl(["PUBLIC", "BOGUS"]))).toThrow(
      CapabilityContractError,
    )
  })
})

describe("externalWrite=true 但 Contract sideEffect=none/proposal 拒绝（≥3）", () => {
  it("sideEffect=none + externalWrite=true 拒绝", () => {
    expect(() =>
      assertImplementationWithinContract(makeContract({ sideEffect: "none" }), makeImpl(["PUBLIC"], true)),
    ).toThrow(CapabilityContractError)
  })

  it("sideEffect=proposal + externalWrite=true 拒绝", () => {
    expect(() =>
      assertImplementationWithinContract(makeContract({ sideEffect: "proposal" }), makeImpl(["PUBLIC"], true)),
    ).toThrow(CapabilityContractError)
  })

  it("sideEffect=none + externalWrite=true 且权限合法仍拒绝", () => {
    expect(() =>
      assertImplementationWithinContract(makeContract({ sideEffect: "none" }), makeImpl([], true)),
    ).toThrow(CapabilityContractError)
  })
})

describe("合法子集通过（≥3）", () => {
  it("allowedDataClasses 为契约允许子集通过", () => {
    expect(() => assertImplementationWithinContract(makeContract(), makeImpl(["PUBLIC"]))).not.toThrow()
  })

  it("allowedDataClasses 含 PUBLIC+INTERNAL 通过", () => {
    expect(() => assertImplementationWithinContract(makeContract(), makeImpl(["PUBLIC", "INTERNAL"]))).not.toThrow()
  })

  it("allowedDataClasses 为空通过", () => {
    expect(() => assertImplementationWithinContract(makeContract(), makeImpl([]))).not.toThrow()
  })

  it("sideEffect=external-write + externalWrite=true 通过", () => {
    expect(() =>
      assertImplementationWithinContract(makeContract({ sideEffect: "external-write" }), makeImpl(["PUBLIC"], true)),
    ).not.toThrow()
  })
})
