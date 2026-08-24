/**
 * ORRIX Capability Contract v1（N0 契约冻结）
 *
 * 唯一事实来源：docs/contracts/orrix-capability-contract-v1.md §3。
 * 本文件只冻结类型形状、运行时校验、守卫与适配器骨架，不实现 Selector /
 * Harness 编译器 / Case 运行时（属 N2–N4）。
 *
 * 三域归属：event-contracts（跨域共享底层）。
 *
 * 数据分级与风险/授权等级的权威来源：
 *   - DataClass   ← context-security.ts 的 DataClassification（四值，禁止重定义）
 *   - RiskLevel   ← shared.ts 的 AutomationLevel（授权等级 L1–L4，禁止重定义）
 *
 * 本文件不 import 任何 openclaw-adapter / apps/web 代码；仅同包相对路径引用。
 */
import type { AutomationLevel } from "./shared"
import type { DataClassification } from "./context-security"
import type { CapabilityRegistration } from "./capability-registration"
import { AutomationLevelSchema } from "./shared"
import { DataClassificationSchema } from "./context-security"

// ============================================================
// 权威类型 re-export（禁止本地重定义，不造第二个权威源）
// ============================================================

/** 数据分级：直接复用 context-security.ts 的 DataClassification（四值，无 SECRET）。 */
export type DataClass = DataClassification

/** 风险/授权等级：直接复用 shared.ts 的 AutomationLevel（L1–L4）。 */
export type RiskLevel = AutomationLevel

// ============================================================
// 枚举（逐字取自契约文档 §3.1，不得增删值）
// ============================================================

export const CAPABILITY_LIFECYCLE = [
  "draft",
  "shadow",
  "canary",
  "active",
  "deprecated",
  "revoked",
] as const
export type CapabilityLifecycle = (typeof CAPABILITY_LIFECYCLE)[number]

export const CAPABILITY_OWNER_TYPE = [
  "platform",
  "orrix-pack",
  "tenant-private",
] as const
export type CapabilityOwnerType = (typeof CAPABILITY_OWNER_TYPE)[number]

export const SIDE_EFFECT = [
  "none",
  "proposal",
  "external-write",
  "irreversible",
] as const
export type SideEffect = (typeof SIDE_EFFECT)[number]

export const CONFLICT_RESOLUTION_MODE = [
  "replace",
  "augment",
  "cross-check",
  "fallback",
] as const
export type ConflictResolutionMode = (typeof CONFLICT_RESOLUTION_MODE)[number]

export const CAPABILITY_EXCLUSION_CODE = [
  "WORKSPACE_SCOPE_VIOLATION",
  "PACK_INCOMPATIBLE",
  "CONTRACT_VERSION_MISMATCH",
  "SCHEMA_MISMATCH",
  "DATA_CLASS_DENIED",
  "TOOL_SCOPE_DENIED",
  "RISK_CEILING_EXCEEDED",
  "BUDGET_EXCEEDED",
  "LIFECYCLE_NOT_SELECTABLE",
  "UNHEALTHY",
  "CIRCUIT_OPEN",
  "QUOTA_EXCEEDED",
  "POLICY_DENIED",
] as const
export type CapabilityExclusionCode = (typeof CAPABILITY_EXCLUSION_CODE)[number]

// ============================================================
// 接口（逐字取自契约文档 §3.2–§3.6）
// ============================================================

/** §3.2 Capability Contract（语义层） */
export interface CapabilityContractV1 {
  /** 语义 ID，全局唯一，点分层级命名。行业前缀由 pack 声明（如 trade / finance / healthcare）。例：<industry>.<domain>.<action> */
  capabilityId: string
  /** 契约主版本。语义/IO/风险上限/副作用发生不兼容变化时必须升主版本 */
  contractVersion: string // semver
  displayName: string
  description: string
  /** 语义所有者：谁拥有这个能力的业务定义权 */
  semanticOwner: {
    type: "platform" | "orrix-pack"
    ownerId: string // e.g. packId（由 pack 声明）
  }
  /** 发现与路由元数据 */
  discovery: {
    domain: string[] // 行业域列表，由 pack 声明
    intentTags: string[] // e.g. ["quote", "pricing", "rfq"]
    caseTypes: string[] // 可参与的 Case 类型，空 = 通用
  }
  /** IO 契约：引用 schema-registry，禁止内联 schema */
  io: {
    inputSchemaRef: string // e.g. "schema://orrix/trade/QuoteRequest@1"
    outputSchemaRef: string // e.g. "schema://orrix/trade/QuoteDraft@1"
    maxInputBytes: number
    maxOutputBytes: number
  }
  /** 证据要求：关键结论必须可溯源 */
  evidence: {
    required: boolean
    requiredEvidenceTypes: string[] // e.g. ["product-specification","cost-basis"]
    minCoverage: number // 0..1，晋升硬门禁使用
  }
  /** 治理上限：任何实现不得突破 */
  governance: {
    riskCeiling: RiskLevel
    sideEffect: SideEffect
    forbiddenDataClasses: DataClass[] // 契约级硬禁，通常含 CONFIDENTIAL/RESTRICTED
    approvalRequired: boolean // 契约级强制审批（实现只能收紧不能放宽）
  }
  lifecycle: CapabilityLifecycle
}

/** §3.3 Capability Implementation（实现层） */
export interface CapabilityImplementationV1 {
  /** 实现 ID，全局唯一。例：pack.<packId>.<capability>.v<N> */
  implementationId: string
  capabilityId: string
  contractVersionRange: string // semver range，e.g. "^1.0.0"
  implementationVersion: string // semver
  owner: {
    type: CapabilityOwnerType
    ownerId: string // packId / tenantId / "platform"
    teamId: string
    onCallRef?: string
  }
  /** 作用域：tenant-private 必须带 workspaceId */
  scope: {
    workspaceId: string | null // platform/pack 级为 null（表示模板），绑定实例化时必填
    packId: string | null
    regions: string[]
  }
  runtime: {
    kind: "orrix-core-skill" | "orrix-core-workflow" | "model-prompt" | "edge-adapter-ref"
    /** 执行引用。edge-adapter-ref 仅允许声明"由 Edge 执行的连接器能力"，不代表本实现有执行权 */
    entryRef: string
    authRef: string | null // 仅 secretRef 形式，禁止明文
    timeoutMs: number
    maxRetries: number
    maxCostUsd: number
  }
  modelProfile: {
    providerAllowlist: string[]
    modelRefs: string[]
    promptVersion: string | null
  } | null
  /** 实现级权限声明：只能是 Contract governance 的子集 */
  permissions: {
    allowedDataClasses: DataClass[]
    toolScopes: string[] // e.g. ["catalog.read","pricing.read","crm.read"]
    externalWrite: boolean // Contract sideEffect=none/proposal 时此处必须为 false
  }
  /** 质量门禁：晋升评审的量化依据 */
  quality: {
    evaluationProfileRef: string // e.g. "eval://<packId>/<profile>-v1"
    minSchemaPassRate: number
    minEvidenceCoverage: number
    minPolicyComplianceRate: number // 通常 = 1.0
    maxHumanOverrideRate: number
  }
  fallback: {
    mode: ConflictResolutionMode | "escalate-human"
    targets: string[] // implementationId 列表，按序降级
  }
  lifecycle: CapabilityLifecycle
}

/** §3.4 Policy Binding（绑定层） */
export interface CapabilityPolicyBindingV1 {
  bindingId: string
  workspaceId: string
  implementationId: string
  enabled: boolean
  priority: number // 同 Contract 多实现冲突时的确定性排序依据之一
  /** 绑定级约束：只能比 Contract/Implementation 更严格 */
  constraints: {
    maxRiskLevel: RiskLevel
    allowedCaseTypes: string[]
    allowExternalWrite: boolean
    approvalRequired: boolean // true 可收紧；Contract 要求 true 时此处不得为 false
    maxCostUsd: number
    maxLatencyMs: number
  }
  effectiveFrom: string // ISO8601
  effectiveTo: string | null
  policySnapshotVersion: string // 与 GovernanceContext.policySnapshotVersion 对齐
}

/** §3.5 Runtime Status（观测层，与版本定义分离） */
export interface CapabilityRuntimeStatusV1 {
  implementationId: string
  observedAt: string
  availability: "healthy" | "degraded" | "unavailable" | "quarantined"
  activeInstances: number
  rollingWindow: {
    windowMinutes: number
    sampleSize: number
    successRate: number
    schemaPassRate: number
    evidenceCoverage: number
    policyViolationRate: number
    p50LatencyMs: number
    p95LatencyMs: number
    avgCostUsd: number
    humanOverrideRate: number
  }
  circuitBreaker: {
    state: "closed" | "open" | "half-open"
    openedAt: string | null
    reason: string | null
  }
}

/** §3.6 路由输出契约（Selector 输入/输出，N2 实现，N0 先冻结形状） */
export interface CapabilityCandidate {
  implementationId: string
  eligible: boolean
  exclusionReasons: CapabilityExclusionCode[]
  score: number | null // eligible=false 时为 null
  scoreBreakdown: {
    match: number
    quality: number
    evidence: number
    health: number
    cost: number
    latency: number
    risk: number
  } | null
}

export interface CapabilityCandidateSet {
  taskId: string
  traceId: string
  capabilityId: string
  policySnapshotVersion: string
  candidates: CapabilityCandidate[] // 必须包含被排除者及其原因
  selected: {
    implementationId: string
    mode: "top-1" | "top-2-cross-check" | "minimal-dag"
    reason: string
  } | null
}

// ============================================================
// 错误与校验结果
// ============================================================

/** 契约校验 / 守卫统一抛出的错误。 */
export class CapabilityContractError extends Error {
  constructor(message: string, public readonly code: string) {
    super(message)
    this.name = "CapabilityContractError"
  }
}

export type ValidationError = { path: string; code: string; message: string }

export type ValidationResult =
  | { ok: true }
  | { ok: false; errors: ValidationError[] }

// ============================================================
// 运行时校验（纯函数，无副作用）
// ============================================================

function verr(path: string, code: string, message: string): ValidationError {
  return { path, code, message }
}

function isStr(v: unknown): v is string {
  return typeof v === "string"
}
function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v)
}
function isBool(v: unknown): v is boolean {
  return typeof v === "boolean"
}
function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}
function isStrArr(v: unknown): v is string[] {
  return Array.isArray(v) && v.every(isStr)
}
function isNonEmptyStr(v: unknown): v is string {
  return isStr(v) && v.length > 0
}
function isSemver(v: string): boolean {
  return /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(v)
}

/** secretRef 形式：secretRef:xxx 或 env:xxx，禁止任何明文凭据（契约 §1.7）。 */
const SECRET_REF_PATTERN = /^(secretRef|env):[A-Za-z0-9_.\-/]+$/

/** 校验 CapabilityContractV1（契约 §3.2）。 */
export function validateCapabilityContract(input: unknown): ValidationResult {
  if (!isObj(input)) {
    return { ok: false, errors: [verr("", "NOT_OBJECT", "输入必须为对象")] }
  }
  const e: ValidationError[] = []

  if (!isNonEmptyStr(input.capabilityId)) {
    e.push(verr("capabilityId", "TYPE_STRING", "capabilityId 必须为非空字符串"))
  }
  if (!isStr(input.contractVersion)) {
    e.push(verr("contractVersion", "TYPE_STRING", "contractVersion 必须为字符串"))
  } else if (!isSemver(input.contractVersion)) {
    e.push(verr("contractVersion", "INVALID_SEMVER", "contractVersion 必须为 semver"))
  }
  if (!isNonEmptyStr(input.displayName)) {
    e.push(verr("displayName", "TYPE_STRING", "displayName 必须为非空字符串"))
  }
  if (!isStr(input.description)) {
    e.push(verr("description", "TYPE_STRING", "description 必须为字符串"))
  }

  // semanticOwner
  if (!isObj(input.semanticOwner)) {
    e.push(verr("semanticOwner", "MISSING", "semanticOwner 缺失"))
  } else {
    const so = input.semanticOwner
    if (so.type !== "platform" && so.type !== "orrix-pack") {
      e.push(verr("semanticOwner.type", "ENUM_OWNER_TYPE", "semanticOwner.type 必须为 platform|orrix-pack"))
    }
    if (!isNonEmptyStr(so.ownerId)) {
      e.push(verr("semanticOwner.ownerId", "TYPE_STRING", "semanticOwner.ownerId 必须为非空字符串"))
    }
  }

  // discovery
  if (!isObj(input.discovery)) {
    e.push(verr("discovery", "MISSING", "discovery 缺失"))
  } else {
    const d = input.discovery
    if (!isStrArr(d.domain)) {
      e.push(verr("discovery.domain", "TYPE_STRING_ARRAY", "discovery.domain 必须为字符串数组"))
    }
    if (!isStrArr(d.intentTags)) {
      e.push(verr("discovery.intentTags", "TYPE_STRING_ARRAY", "discovery.intentTags 必须为字符串数组"))
    }
    if (!isStrArr(d.caseTypes)) {
      e.push(verr("discovery.caseTypes", "TYPE_STRING_ARRAY", "discovery.caseTypes 必须为字符串数组"))
    }
  }

  // io
  if (!isObj(input.io)) {
    e.push(verr("io", "MISSING", "io 缺失"))
  } else {
    const io = input.io
    if (!isNonEmptyStr(io.inputSchemaRef)) {
      e.push(verr("io.inputSchemaRef", "TYPE_STRING", "io.inputSchemaRef 必须为非空字符串"))
    }
    if (!isNonEmptyStr(io.outputSchemaRef)) {
      e.push(verr("io.outputSchemaRef", "TYPE_STRING", "io.outputSchemaRef 必须为非空字符串"))
    }
    if (!isNum(io.maxInputBytes) || io.maxInputBytes <= 0) {
      e.push(verr("io.maxInputBytes", "POSITIVE_NUMBER", "io.maxInputBytes 必须为正数"))
    }
    if (!isNum(io.maxOutputBytes) || io.maxOutputBytes <= 0) {
      e.push(verr("io.maxOutputBytes", "POSITIVE_NUMBER", "io.maxOutputBytes 必须为正数"))
    }
  }

  // evidence
  if (!isObj(input.evidence)) {
    e.push(verr("evidence", "MISSING", "evidence 缺失"))
  } else {
    const ev = input.evidence
    if (!isBool(ev.required)) {
      e.push(verr("evidence.required", "TYPE_BOOLEAN", "evidence.required 必须为布尔值"))
    }
    if (!isStrArr(ev.requiredEvidenceTypes)) {
      e.push(verr("evidence.requiredEvidenceTypes", "TYPE_STRING_ARRAY", "evidence.requiredEvidenceTypes 必须为字符串数组"))
    }
    if (!isNum(ev.minCoverage) || ev.minCoverage < 0 || ev.minCoverage > 1) {
      e.push(verr("evidence.minCoverage", "RANGE_0_1", "evidence.minCoverage 必须在 [0,1]"))
    }
  }

  // governance
  if (!isObj(input.governance)) {
    e.push(verr("governance", "MISSING", "governance 缺失"))
  } else {
    const g = input.governance
    if (!AutomationLevelSchema.safeParse(g.riskCeiling).success) {
      e.push(verr("governance.riskCeiling", "ENUM_RISK_LEVEL", "governance.riskCeiling 必须为 L1|L2|L3|L4"))
    }
    if (!(SIDE_EFFECT as readonly string[]).includes(g.sideEffect as string)) {
      e.push(verr("governance.sideEffect", "ENUM_SIDE_EFFECT", "governance.sideEffect 越界"))
    }
    if (!isStrArr(g.forbiddenDataClasses)) {
      e.push(verr("governance.forbiddenDataClasses", "TYPE_STRING_ARRAY", "governance.forbiddenDataClasses 必须为字符串数组"))
    } else if (!g.forbiddenDataClasses.every((dc) => DataClassificationSchema.safeParse(dc).success)) {
      e.push(verr("governance.forbiddenDataClasses", "ENUM_DATA_CLASS", "governance.forbiddenDataClasses 含非法数据分级"))
    }
    if (!isBool(g.approvalRequired)) {
      e.push(verr("governance.approvalRequired", "TYPE_BOOLEAN", "governance.approvalRequired 必须为布尔值"))
    }
  }

  if (!(CAPABILITY_LIFECYCLE as readonly string[]).includes(input.lifecycle as string)) {
    e.push(verr("lifecycle", "ENUM_LIFECYCLE", "lifecycle 越界"))
  }

  return e.length === 0 ? { ok: true } : { ok: false, errors: e }
}

/** 校验 CapabilityImplementationV1（契约 §3.3）。 */
export function validateCapabilityImplementation(input: unknown): ValidationResult {
  if (!isObj(input)) {
    return { ok: false, errors: [verr("", "NOT_OBJECT", "输入必须为对象")] }
  }
  const e: ValidationError[] = []

  if (!isNonEmptyStr(input.implementationId)) {
    e.push(verr("implementationId", "TYPE_STRING", "implementationId 必须为非空字符串"))
  }
  if (!isNonEmptyStr(input.capabilityId)) {
    e.push(verr("capabilityId", "TYPE_STRING", "capabilityId 必须为非空字符串"))
  }
  if (!isNonEmptyStr(input.contractVersionRange)) {
    e.push(verr("contractVersionRange", "TYPE_STRING", "contractVersionRange 必须为非空字符串"))
  }
  if (!isStr(input.implementationVersion)) {
    e.push(verr("implementationVersion", "TYPE_STRING", "implementationVersion 必须为字符串"))
  } else if (!isSemver(input.implementationVersion)) {
    e.push(verr("implementationVersion", "INVALID_SEMVER", "implementationVersion 必须为 semver"))
  }

  // owner
  if (!isObj(input.owner)) {
    e.push(verr("owner", "MISSING", "owner 缺失"))
  } else {
    const o = input.owner
    if (!(CAPABILITY_OWNER_TYPE as readonly string[]).includes(o.type as string)) {
      e.push(verr("owner.type", "ENUM_OWNER_TYPE", "owner.type 越界"))
    }
    if (!isNonEmptyStr(o.ownerId)) {
      e.push(verr("owner.ownerId", "TYPE_STRING", "owner.ownerId 必须为非空字符串"))
    }
    if (!isNonEmptyStr(o.teamId)) {
      e.push(verr("owner.teamId", "TYPE_STRING", "owner.teamId 必须为非空字符串"))
    }
  }

  // scope
  if (!isObj(input.scope)) {
    e.push(verr("scope", "MISSING", "scope 缺失"))
  } else {
    const s = input.scope
    if (s.workspaceId !== null && s.workspaceId !== undefined && !isNonEmptyStr(s.workspaceId)) {
      e.push(verr("scope.workspaceId", "TYPE_STRING", "scope.workspaceId 必须为 null 或非空字符串"))
    }
    if (s.packId !== null && s.packId !== undefined && !isNonEmptyStr(s.packId)) {
      e.push(verr("scope.packId", "TYPE_STRING", "scope.packId 必须为 null 或非空字符串"))
    }
    if (!isStrArr(s.regions)) {
      e.push(verr("scope.regions", "TYPE_STRING_ARRAY", "scope.regions 必须为字符串数组"))
    }
  }

  // runtime
  if (!isObj(input.runtime)) {
    e.push(verr("runtime", "MISSING", "runtime 缺失"))
  } else {
    const r = input.runtime
    const KINDS = ["orrix-core-skill", "orrix-core-workflow", "model-prompt", "edge-adapter-ref"]
    if (!KINDS.includes(r.kind as string)) {
      e.push(verr("runtime.kind", "ENUM_RUNTIME_KIND", "runtime.kind 越界"))
    }
    if (!isNonEmptyStr(r.entryRef)) {
      e.push(verr("runtime.entryRef", "TYPE_STRING", "runtime.entryRef 必须为非空字符串"))
    }
    if (r.authRef !== null && r.authRef !== undefined) {
      if (!isStr(r.authRef) || !SECRET_REF_PATTERN.test(r.authRef)) {
        e.push(verr("runtime.authRef", "AUTH_REF_NOT_SECRET_REF", "runtime.authRef 必须为 secretRef:/env: 形式，禁止明文"))
      }
    }
    if (!isNum(r.timeoutMs) || r.timeoutMs <= 0) {
      e.push(verr("runtime.timeoutMs", "POSITIVE_NUMBER", "runtime.timeoutMs 必须为正数"))
    }
    if (!isNum(r.maxRetries) || r.maxRetries < 0) {
      e.push(verr("runtime.maxRetries", "NON_NEGATIVE_NUMBER", "runtime.maxRetries 必须为非负整数"))
    }
    if (!isNum(r.maxCostUsd) || r.maxCostUsd < 0) {
      e.push(verr("runtime.maxCostUsd", "NON_NEGATIVE_NUMBER", "runtime.maxCostUsd 必须为非负数"))
    }
  }

  // modelProfile（可 null）
  if (input.modelProfile !== null && input.modelProfile !== undefined) {
    if (!isObj(input.modelProfile)) {
      e.push(verr("modelProfile", "TYPE_OBJECT", "modelProfile 必须为对象或 null"))
    } else {
      const mp = input.modelProfile
      if (!isStrArr(mp.providerAllowlist)) {
        e.push(verr("modelProfile.providerAllowlist", "TYPE_STRING_ARRAY", "providerAllowlist 必须为字符串数组"))
      }
      if (!isStrArr(mp.modelRefs)) {
        e.push(verr("modelProfile.modelRefs", "TYPE_STRING_ARRAY", "modelRefs 必须为字符串数组"))
      }
      if (mp.promptVersion !== null && mp.promptVersion !== undefined && !isStr(mp.promptVersion)) {
        e.push(verr("modelProfile.promptVersion", "TYPE_STRING", "promptVersion 必须为 null 或字符串"))
      }
    }
  }

  // permissions
  if (!isObj(input.permissions)) {
    e.push(verr("permissions", "MISSING", "permissions 缺失"))
  } else {
    const p = input.permissions
    if (!isStrArr(p.allowedDataClasses)) {
      e.push(verr("permissions.allowedDataClasses", "TYPE_STRING_ARRAY", "allowedDataClasses 必须为字符串数组"))
    } else if (!p.allowedDataClasses.every((dc) => DataClassificationSchema.safeParse(dc).success)) {
      e.push(verr("permissions.allowedDataClasses", "ENUM_DATA_CLASS", "allowedDataClasses 含非法数据分级"))
    }
    if (!isStrArr(p.toolScopes)) {
      e.push(verr("permissions.toolScopes", "TYPE_STRING_ARRAY", "toolScopes 必须为字符串数组"))
    }
    if (!isBool(p.externalWrite)) {
      e.push(verr("permissions.externalWrite", "TYPE_BOOLEAN", "externalWrite 必须为布尔值"))
    }
  }

  // quality
  if (!isObj(input.quality)) {
    e.push(verr("quality", "MISSING", "quality 缺失"))
  } else {
    const q = input.quality
    if (!isNonEmptyStr(q.evaluationProfileRef)) {
      e.push(verr("quality.evaluationProfileRef", "TYPE_STRING", "evaluationProfileRef 必须为非空字符串"))
    }
    if (!isNum(q.minSchemaPassRate) || q.minSchemaPassRate < 0 || q.minSchemaPassRate > 1) {
      e.push(verr("quality.minSchemaPassRate", "RANGE_0_1", "minSchemaPassRate 必须在 [0,1]"))
    }
    if (!isNum(q.minEvidenceCoverage) || q.minEvidenceCoverage < 0 || q.minEvidenceCoverage > 1) {
      e.push(verr("quality.minEvidenceCoverage", "RANGE_0_1", "minEvidenceCoverage 必须在 [0,1]"))
    }
    if (!isNum(q.minPolicyComplianceRate) || q.minPolicyComplianceRate < 0 || q.minPolicyComplianceRate > 1) {
      e.push(verr("quality.minPolicyComplianceRate", "RANGE_0_1", "minPolicyComplianceRate 必须在 [0,1]"))
    }
    if (!isNum(q.maxHumanOverrideRate) || q.maxHumanOverrideRate < 0 || q.maxHumanOverrideRate > 1) {
      e.push(verr("quality.maxHumanOverrideRate", "RANGE_0_1", "maxHumanOverrideRate 必须在 [0,1]"))
    }
  }

  // fallback
  if (!isObj(input.fallback)) {
    e.push(verr("fallback", "MISSING", "fallback 缺失"))
  } else {
    const f = input.fallback
    const MODES = [...CONFLICT_RESOLUTION_MODE, "escalate-human"] as readonly string[]
    if (!MODES.includes(f.mode as string)) {
      e.push(verr("fallback.mode", "ENUM_FALLBACK_MODE", "fallback.mode 越界"))
    }
    if (!isStrArr(f.targets)) {
      e.push(verr("fallback.targets", "TYPE_STRING_ARRAY", "fallback.targets 必须为字符串数组"))
    }
  }

  if (!(CAPABILITY_LIFECYCLE as readonly string[]).includes(input.lifecycle as string)) {
    e.push(verr("lifecycle", "ENUM_LIFECYCLE", "lifecycle 越界"))
  }

  // 交叉约束：tenant-private 实现必须携带 workspaceId（契约 §3.3 scope）
  const ownerType = isObj(input.owner) ? input.owner.type : undefined
  const scopeWs = isObj(input.scope) ? input.scope.workspaceId : undefined
  if (ownerType === "tenant-private" && (scopeWs === null || scopeWs === undefined || scopeWs === "")) {
    e.push(verr("scope.workspaceId", "WORKSPACE_REQUIRED_FOR_TENANT_PRIVATE", "tenant-private 实现必须携带非空 workspaceId"))
  }

  return e.length === 0 ? { ok: true } : { ok: false, errors: e }
}

/** 校验 CapabilityPolicyBindingV1（契约 §3.4）。 */
export function validatePolicyBinding(input: unknown): ValidationResult {
  if (!isObj(input)) {
    return { ok: false, errors: [verr("", "NOT_OBJECT", "输入必须为对象")] }
  }
  const e: ValidationError[] = []

  if (!isNonEmptyStr(input.bindingId)) {
    e.push(verr("bindingId", "TYPE_STRING", "bindingId 必须为非空字符串"))
  }
  if (!isNonEmptyStr(input.workspaceId)) {
    e.push(verr("workspaceId", "TYPE_STRING", "workspaceId 必须为非空字符串"))
  }
  if (!isNonEmptyStr(input.implementationId)) {
    e.push(verr("implementationId", "TYPE_STRING", "implementationId 必须为非空字符串"))
  }
  if (!isBool(input.enabled)) {
    e.push(verr("enabled", "TYPE_BOOLEAN", "enabled 必须为布尔值"))
  }
  if (!isNum(input.priority)) {
    e.push(verr("priority", "TYPE_NUMBER", "priority 必须为数字"))
  }

  if (!isObj(input.constraints)) {
    e.push(verr("constraints", "MISSING", "constraints 缺失"))
  } else {
    const c = input.constraints
    if (!AutomationLevelSchema.safeParse(c.maxRiskLevel).success) {
      e.push(verr("constraints.maxRiskLevel", "ENUM_RISK_LEVEL", "constraints.maxRiskLevel 必须为 L1|L2|L3|L4"))
    }
    if (!isStrArr(c.allowedCaseTypes)) {
      e.push(verr("constraints.allowedCaseTypes", "TYPE_STRING_ARRAY", "constraints.allowedCaseTypes 必须为字符串数组"))
    }
    if (!isBool(c.allowExternalWrite)) {
      e.push(verr("constraints.allowExternalWrite", "TYPE_BOOLEAN", "constraints.allowExternalWrite 必须为布尔值"))
    }
    if (!isBool(c.approvalRequired)) {
      e.push(verr("constraints.approvalRequired", "TYPE_BOOLEAN", "constraints.approvalRequired 必须为布尔值"))
    }
    if (!isNum(c.maxCostUsd) || c.maxCostUsd < 0) {
      e.push(verr("constraints.maxCostUsd", "NON_NEGATIVE_NUMBER", "constraints.maxCostUsd 必须为非负数"))
    }
    if (!isNum(c.maxLatencyMs) || c.maxLatencyMs <= 0) {
      e.push(verr("constraints.maxLatencyMs", "POSITIVE_NUMBER", "constraints.maxLatencyMs 必须为正数"))
    }
  }

  if (!isNonEmptyStr(input.effectiveFrom)) {
    e.push(verr("effectiveFrom", "TYPE_STRING", "effectiveFrom 必须为非空字符串（ISO8601）"))
  }
  if (input.effectiveTo !== null && input.effectiveTo !== undefined && !isStr(input.effectiveTo)) {
    e.push(verr("effectiveTo", "TYPE_STRING", "effectiveTo 必须为 null 或字符串"))
  }
  if (!isNonEmptyStr(input.policySnapshotVersion)) {
    e.push(verr("policySnapshotVersion", "TYPE_STRING", "policySnapshotVersion 必须为非空字符串"))
  }

  return e.length === 0 ? { ok: true } : { ok: false, errors: e }
}

// ============================================================
// 守卫（纯函数，违规抛 CapabilityContractError）
// ============================================================

/**
 * Implementation 权限必须是 Contract 治理上限的子集。
 *
 * 检查：
 *  1. impl.permissions.allowedDataClasses 不得含契约 forbiddenDataClasses 或非法分级
 *  2. Contract sideEffect ∈ {none, proposal} 时 impl.permissions.externalWrite 必须为 false
 */
export function assertImplementationWithinContract(
  contract: CapabilityContractV1,
  impl: CapabilityImplementationV1,
): void {
  const forbidden = new Set(contract.governance.forbiddenDataClasses)
  for (const dc of impl.permissions.allowedDataClasses) {
    if (!DataClassificationSchema.safeParse(dc).success) {
      throw new CapabilityContractError(
        `impl.permissions.allowedDataClasses 含非法数据分级: ${String(dc)}`,
        "DATA_CLASS_DENIED",
      )
    }
    if (forbidden.has(dc)) {
      throw new CapabilityContractError(
        `impl.permissions.allowedDataClasses 突破契约 forbiddenDataClasses: ${dc}`,
        "DATA_CLASS_DENIED",
      )
    }
  }
  const se = contract.governance.sideEffect
  if (impl.permissions.externalWrite && (se === "none" || se === "proposal")) {
    throw new CapabilityContractError(
      `Contract sideEffect=${se} 时 impl.permissions.externalWrite 必须为 false`,
      "TOOL_SCOPE_DENIED",
    )
  }
}

/** 生命周期合法转换表（契约 §5 唯一事实）。 */
const LIFECYCLE_TRANSITIONS: Record<CapabilityLifecycle, readonly CapabilityLifecycle[]> = {
  draft: ["shadow", "revoked"],
  shadow: ["canary", "revoked"],
  canary: ["active", "revoked"],
  active: ["deprecated", "revoked"],
  deprecated: ["revoked"],
  revoked: ["draft"],
}

/** 生命周期转换合法性：非法转换抛 CapabilityContractError。 */
export function assertLifecycleTransition(
  from: CapabilityLifecycle,
  to: CapabilityLifecycle,
): void {
  const allowed = LIFECYCLE_TRANSITIONS[from]
  if (!allowed || !allowed.includes(to)) {
    throw new CapabilityContractError(
      `非法生命周期转换: ${from} → ${to}`,
      "LIFECYCLE_TRANSITION_INVALID",
    )
  }
}

// ============================================================
// semver range 匹配（最小实现，不引新依赖）
// ============================================================

function parseSemver(v: string): [number, number, number] | null {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v)
  if (!m) return null
  return [Number(m[1]), Number(m[2]), Number(m[3])]
}

function compareSemver(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1
  }
  return 0
}

function satisfiesSingle(v: [number, number, number], constraint: string): boolean {
  let c = constraint.trim()
  let op: "eq" | "gte" | "gt" | "lte" | "lt" | "caret" | "tilde" = "eq"
  if (c.startsWith(">=")) { op = "gte"; c = c.slice(2) }
  else if (c.startsWith("<=")) { op = "lte"; c = c.slice(2) }
  else if (c.startsWith(">")) { op = "gt"; c = c.slice(1) }
  else if (c.startsWith("<")) { op = "lt"; c = c.slice(1) }
  else if (c.startsWith("^")) { op = "caret"; c = c.slice(1) }
  else if (c.startsWith("~")) { op = "tilde"; c = c.slice(1) }
  else if (c.startsWith("=")) { op = "eq"; c = c.slice(1) }

  const target = parseSemver(c)
  if (!target) return false
  const cmp = compareSemver(v, target)

  switch (op) {
    case "eq":
      return cmp === 0
    case "gte":
      return cmp >= 0
    case "gt":
      return cmp > 0
    case "lte":
      return cmp <= 0
    case "lt":
      return cmp < 0
    case "tilde":
      // ~x.y.z := >=x.y.z && <x.(y+1).0
      return v[0] === target[0] && v[1] === target[1] && v[2] >= target[2]
    case "caret": {
      // ^x.y.z := >=x.y.z && <(x+1).0.0；x==0 时 <0.(y+1).0
      if (v[0] !== target[0]) return false
      if (v[0] === 0) {
        if (v[1] !== target[1]) return false
        return v[2] >= target[2]
      }
      if (v[1] !== target[1]) return v[1] > target[1]
      return v[2] >= target[2]
    }
  }
}

/**
 * 判断 version 是否满足 semver range。
 * 支持 ^x.y.z / ~x.y.z / x.y.z / >=x.y.z <a.b.c（多约束空格分隔，AND 语义）。
 */
export function satisfiesContractRange(version: string, range: string): boolean {
  const parsed = parseSemver(version)
  if (!parsed) return false
  const constraints = range.trim().split(/\s+/).filter(Boolean)
  if (constraints.length === 0) return false
  return constraints.every((c) => satisfiesSingle(parsed, c))
}

// ============================================================
// 旧契约适配器（迁移路径，禁止静默丢弃字段）
// ============================================================

export interface CapabilityContractAdapterResult {
  contract: CapabilityContractV1
  /** 无法映射到 Contract 的旧字段（对应 diff 报告表 B 与 relocate/rename 字段），禁止静默丢弃。 */
  unmappedFields: string[]
}

const LEGACY_STATUS_TO_LIFECYCLE: Record<string, CapabilityLifecycle> = {
  draft: "draft",
  active: "active",
  deprecated: "deprecated",
  yanked: "revoked",
}

/**
 * 旧 CapabilityRegistration → CapabilityContractV1 适配器骨架。
 *
 * 映射严格按 docs/n0/capability-registration-diff-report.md 表 A；无法映射的
 * 字段进入 unmappedFields，禁止静默丢弃。仅 1:1 可映射字段落 Contract，其余
 * （relocate 到 Implementation/PolicyBinding/RuntimeStatus 的字段、内联 schema
 * record、治理痕迹字段）一律记录进 unmappedFields。
 */
export function toCapabilityContractV1(
  legacy: CapabilityRegistration,
): CapabilityContractAdapterResult {
  const unmappedFields: string[] = []

  const lifecycle: CapabilityLifecycle =
    legacy.status !== undefined && LEGACY_STATUS_TO_LIFECYCLE[legacy.status] !== undefined
      ? LEGACY_STATUS_TO_LIFECYCLE[legacy.status]
      : "draft"

  const contract: CapabilityContractV1 = {
    capabilityId: legacy.capabilityId,
    contractVersion: legacy.version,
    displayName: legacy.displayName ?? legacy.name ?? legacy.capabilityId,
    description: legacy.description ?? "",
    semanticOwner: { type: "orrix-pack", ownerId: "unknown" },
    discovery: {
      domain: [],
      intentTags: legacy.tags ?? [],
      caseTypes: [],
    },
    io: {
      inputSchemaRef: "",
      outputSchemaRef: "",
      maxInputBytes: 1024 * 1024,
      maxOutputBytes: 1024 * 1024,
    },
    evidence: { required: false, requiredEvidenceTypes: [], minCoverage: 0 },
    governance: {
      riskCeiling: "L1",
      sideEffect: "none",
      forbiddenDataClasses: ["CONFIDENTIAL", "RESTRICTED"],
      approvalRequired: false,
    },
    lifecycle,
  }

  // 记录无法 1:1 映射到 Contract 的旧字段（对齐 diff 报告表 B）
  const maybe = (cond: boolean, field: string) => {
    if (cond) unmappedFields.push(field)
  }
  maybe(legacy.name !== undefined, "name")
  maybe(legacy.type !== undefined, "type")
  maybe(legacy.capabilityType !== undefined, "capabilityType")
  maybe(legacy.runtimeId !== undefined, "runtimeId")
  maybe(legacy.workspaceId !== undefined, "workspaceId")
  maybe(legacy.supportedActionTypes !== undefined, "supportedActionTypes")
  maybe(legacy.automationLevelCeiling !== undefined, "automationLevelCeiling")
  maybe(legacy.riskLevelCeiling !== undefined, "riskLevelCeiling")
  maybe(legacy.inputSchema !== undefined, "inputSchema")
  maybe(legacy.outputSchema !== undefined, "outputSchema")
  maybe(legacy.registeredAt !== undefined, "registeredAt")
  maybe(legacy.lastHeartbeatAt !== undefined, "lastHeartbeatAt")
  maybe(legacy.healthStatus !== undefined, "healthStatus")
  maybe(legacy.successCount !== undefined, "successCount")
  maybe(legacy.failureCount !== undefined, "failureCount")
  maybe(legacy.avgLatencyMs !== undefined, "avgLatencyMs")
  maybe(legacy.lastHealthCheckAt !== undefined, "lastHealthCheckAt")
  maybe(legacy.changelog !== undefined, "changelog")
  maybe(legacy.publishedAt !== undefined, "publishedAt")
  maybe(legacy.publishedBy !== undefined, "publishedBy")
  maybe(legacy.deprecatedAt !== undefined, "deprecatedAt")
  maybe(legacy.deprecatedBy !== undefined, "deprecatedBy")
  maybe(legacy.deprecationReason !== undefined, "deprecationReason")

  return { contract, unmappedFields }
}
