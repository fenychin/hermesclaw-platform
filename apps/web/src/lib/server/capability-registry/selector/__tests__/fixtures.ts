/**
 * Selector 单测共享 fixtures（对齐契约 §3.2 / §3.3 / §3.5）。
 */
import type {
  CapabilityContractV1,
  CapabilityImplementationV1,
  CapabilityRuntimeStatusV1,
} from "@orrix/agent-os/event-contracts"

export function makeContract(overrides: Partial<CapabilityContractV1> = {}): CapabilityContractV1 {
  return {
    capabilityId: "trade.quote.generate",
    contractVersion: "1.0.0",
    displayName: "报价生成",
    description: "生成报价草案",
    semanticOwner: { type: "orrix-pack", ownerId: "foreign-trade" },
    discovery: { domain: ["foreign-trade"], intentTags: ["quote", "pricing"], caseTypes: [] },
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
    ...overrides,
  }
}

export function makeImpl(overrides: Partial<CapabilityImplementationV1> = {}): CapabilityImplementationV1 {
  return {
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
    ...overrides,
  }
}

export function makeStatus(
  overrides: Partial<CapabilityRuntimeStatusV1> = {},
): CapabilityRuntimeStatusV1 {
  return {
    implementationId: "pack.foreign-trade.quote.generate.v1",
    observedAt: "2026-08-13T00:00:00.000Z",
    availability: "healthy",
    activeInstances: 1,
    rollingWindow: {
      windowMinutes: 60,
      sampleSize: 100,
      successRate: 0.99,
      schemaPassRate: 0.95,
      evidenceCoverage: 0.85,
      policyViolationRate: 0.01,
      p50LatencyMs: 200,
      p95LatencyMs: 400,
      avgCostUsd: 0.5,
      humanOverrideRate: 0.02,
    },
    circuitBreaker: { state: "closed", openedAt: null, reason: null },
    ...overrides,
  }
}
