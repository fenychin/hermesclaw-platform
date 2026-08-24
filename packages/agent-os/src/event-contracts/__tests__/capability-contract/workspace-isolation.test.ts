import { describe, it, expect } from "vitest"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, resolve } from "node:path"
import {
  validateCapabilityImplementation,
  validatePolicyBinding,
  type CapabilityImplementationV1,
  type CapabilityPolicyBindingV1,
} from "../../capability-contract"

const __dirname = dirname(fileURLToPath(import.meta.url))
const SCHEMA_PATH = resolve(__dirname, "../../../../../../prisma/schema.prisma")

function extractModel(schema: string, modelName: string): string {
  const m = schema.match(new RegExp(`model ${modelName} \\{([\\s\\S]*?)\\n\\}`))
  return m ? m[1] : ""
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
    permissions: { allowedDataClasses: ["PUBLIC"], toolScopes: ["catalog.read"], externalWrite: false },
    quality: {
      evaluationProfileRef: "eval://foreign-trade/quote-v1",
      minSchemaPassRate: 0.9,
      minEvidenceCoverage: 0.8,
      minPolicyComplianceRate: 1.0,
      maxHumanOverrideRate: 0.1,
    },
    fallback: { mode: "fallback", targets: [] },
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

describe("① 5 个 Prisma model 均含 workspaceId 字段（schema 文本断言）", () => {
  const schema = readFileSync(SCHEMA_PATH, "utf-8")
  const models = [
    "OrrixCapabilityContract",
    "OrrixCapabilityImplementation",
    "OrrixCapabilityPolicyBinding",
    "OrrixCapabilityRuntimeStatus",
    "OrrixCapabilityAuditEvent",
  ]

  it.each(models.map((m) => [m]))("model %s 含 workspaceId", (m) => {
    const block = extractModel(schema, m)
    expect(block).not.toBe("")
    expect(block).toMatch(/workspaceId\s+String/)
  })

  it("5 个模型均存在", () => {
    for (const m of models) {
      expect(schema).toContain(`model ${m}`)
    }
  })
})

describe("② tenant-private 实现 workspaceId=null 拒绝", () => {
  it("tenant-private + workspaceId=null 拒绝", () => {
    const r = validateCapabilityImplementation(
      makeImpl({
        owner: { type: "tenant-private", ownerId: "tenant-1", teamId: "t" },
        scope: { workspaceId: null, packId: null, regions: [] },
      }),
    )
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors.some((e) => e.code === "WORKSPACE_REQUIRED_FOR_TENANT_PRIVATE")).toBe(true)
  })

  it("tenant-private + workspaceId 空字符串拒绝", () => {
    const r = validateCapabilityImplementation(
      makeImpl({
        owner: { type: "tenant-private", ownerId: "tenant-1", teamId: "t" },
        scope: { workspaceId: "", packId: null, regions: [] },
      }),
    )
    expect(r.ok).toBe(false)
  })

  it("tenant-private + 非空 workspaceId 通过", () => {
    const r = validateCapabilityImplementation(
      makeImpl({
        owner: { type: "tenant-private", ownerId: "tenant-1", teamId: "t" },
        scope: { workspaceId: "ws-1", packId: null, regions: [] },
      }),
    )
    expect(r.ok).toBe(true)
  })
})

describe("③ PolicyBinding 缺 workspaceId 拒绝", () => {
  it("workspaceId 空字符串拒绝", () => {
    const r = validatePolicyBinding(makeBinding({ workspaceId: "" }))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors.some((e) => e.path === "workspaceId")).toBe(true)
  })

  it("workspaceId 缺失拒绝", () => {
    const broken = makeBinding() as Record<string, unknown>
    delete broken.workspaceId
    expect(validatePolicyBinding(broken).ok).toBe(false)
  })
})
