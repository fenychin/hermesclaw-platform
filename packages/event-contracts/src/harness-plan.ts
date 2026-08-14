/**
 * HarnessPlan Contract —— ORRIX 任务级最小执行计划（N3）
 *
 * 域：Hermes Control Kernel 控制面（计划 / 授权 / 收敛）。
 *
 * ⚠️ 与既有 harness-proposal.ts / harness-bundle.ts（Harness 演进治理）语义不同：
 *   - 本文件是「任务级最小执行计划」：一次性编译 → 授权 → 执行 → 收敛 → 归档。
 *   - 既有 harness-proposal/bundle 是「能力 Mesh 演进治理」：快照/提案/自迭代。
 *   两者互链不同义，禁止混用字段。
 *
 * 节点类型最小集（N3）：CAPABILITY / VALIDATOR / APPROVAL_GATE / ACTION。
 * WAIT / COMPENSATE / REPLAN / DECISION_GATE 推迟 N4。
 *
 * 本文件不 import 任何 openclaw-adapter / apps/web 代码；仅同包相对路径引用。
 */
import { createHash } from "node:crypto"
import { z } from "zod"
import {
  IdSchema,
  VersionSchema,
  TimestampSchema,
  RiskLevelSchema,
  PayloadSchema,
} from "./shared"

/** HarnessPlan 契约语义版本。 */
export const HARNESS_PLAN_VERSION = "1.0.0"

// ============================================================
// 节点类型（四类判别联合）
// ============================================================

export const HARNESS_NODE_TYPE = [
  "CAPABILITY",
  "VALIDATOR",
  "APPROVAL_GATE",
  "ACTION",
] as const
export type HarnessNodeType = (typeof HARNESS_NODE_TYPE)[number]

/** 收敛类型（VALIDATOR 节点 / HarnessConvergenceResult 共用）。 */
export const CONVERGENCE_TYPE = ["schema", "evidence", "conflict", "policy"] as const
export type ConvergenceType = (typeof CONVERGENCE_TYPE)[number]

const nodeId = IdSchema

/** CAPABILITY 节点：执行一个能力实现（版本冻结），输入为 ContextCapsule 引用。 */
export const CapabilityNodeSchema = z.object({
  type: z.literal("CAPABILITY"),
  nodeId,
  capabilityId: z.string().min(1),
  implementationId: z.string().min(1),
  implementationVersion: VersionSchema,
  /** 节点级最小 ContextCapsule 引用（不内联上下文，只存引用）。 */
  inputRef: z.string().min(1),
  /** 能力契约 io.outputSchemaRef 的引用。 */
  outputSchemaRef: z.string().min(1),
  dependsOn: z.array(z.string()),
})

/** VALIDATOR 节点：对上游节点结果执行四类收敛。 */
export const ValidatorNodeSchema = z.object({
  type: z.literal("VALIDATOR"),
  nodeId,
  convergenceTypes: z.array(z.enum(CONVERGENCE_TYPE)).min(1),
  dependsOn: z.array(z.string()),
})

/** APPROVAL_GATE 节点：高风险动作前的人工审批门。 */
export const ApprovalGateNodeSchema = z.object({
  type: z.literal("APPROVAL_GATE"),
  nodeId,
  requiredRiskLevel: RiskLevelSchema,
  /** 执行前回填已通过的 ApprovalCheckpoint 引用。 */
  approvalCheckpointId: z.string().min(1).nullable(),
  dependsOn: z.array(z.string()),
})

/** ACTION 节点：外部动作，映射到既有 ExecutionProposal → 执行 → ActionReceipt 链路。 */
export const ActionNodeSchema = z.object({
  type: z.literal("ACTION"),
  nodeId,
  /** 映射到 ExecutionProposal.proposalId。 */
  executionProposalId: z.string().min(1),
  isExternalAction: z.boolean(),
  isIrreversible: z.boolean(),
  compensationStrategy: z.string().min(1),
  dependsOn: z.array(z.string()),
})

export const HarnessNodeSchema = z.discriminatedUnion("type", [
  CapabilityNodeSchema,
  ValidatorNodeSchema,
  ApprovalGateNodeSchema,
  ActionNodeSchema,
])
export type HarnessNode = z.infer<typeof HarnessNodeSchema>

// ============================================================
// 版本冻结块（编译时锁定，演进治理变更不影响已冻结 Plan）
// ============================================================

/** 版本冻结块的值：宽松版本串（capability/pack 用 semver，schema 用 "1"，prompt 用 "v1" 等，不强制 semver）。 */
const versionStringSchema = z.string().min(1)

export const VersionFreezeBlockSchema = z.object({
  /** implementationId → implementationVersion */
  capabilityVersions: z.record(z.string(), versionStringSchema),
  /** packId → packVersion */
  packVersions: z.record(z.string(), versionStringSchema),
  /** promptId → promptVersion */
  promptVersions: z.record(z.string(), versionStringSchema),
  /** schemaRef → schemaVersion */
  schemaVersions: z.record(z.string(), versionStringSchema),
})
export type VersionFreezeBlock = z.infer<typeof VersionFreezeBlockSchema>

// ============================================================
// HarnessPlan
// ============================================================

export const HarnessPlanSchema = z.object({
  version: z.literal(HARNESS_PLAN_VERSION),
  planId: IdSchema,
  taskId: IdSchema,
  workspaceId: IdSchema,
  /** 策略快照版本 ID（非 semver，对齐 GovernanceContext.policySnapshotVersion）。 */
  policySnapshotVersion: z.string().min(1),
  /** 编译时冻结的版本块（capability/pack/prompt/schema）。 */
  frozenVersions: VersionFreezeBlockSchema,
  nodes: z.array(HarnessNodeSchema).min(1).max(50),
  budget: z.object({
    maxCostUsd: z.number().nonnegative(),
    maxExternalActions: z.number().int().nonnegative(),
  }),
  risk: RiskLevelSchema,
  /** 计划内是否存在需审批的高风险节点（编译时判定）。 */
  approvalGateRequired: z.boolean(),
  /** 内容寻址哈希（computePlanHash，覆盖除 planHash 外全部字段）。 */
  planHash: z.string().min(1),
})
export type HarnessPlanV1 = z.infer<typeof HarnessPlanSchema>

// ============================================================
// HarnessAuthorization
// ============================================================

export const HARNESS_AUTHZ_ISSUANCE_MODE = ["auto-policy", "human-approval"] as const
export type HarnessAuthzIssuanceMode = (typeof HARNESS_AUTHZ_ISSUANCE_MODE)[number]

export const HarnessAuthorizationSchema = z.object({
  authorizationId: IdSchema,
  planId: IdSchema,
  planHash: z.string().min(1),
  scope: z.object({
    allowedNodeIds: z.array(z.string()),
    allowedToolScopes: z.array(z.string()),
    maxCostUsd: z.number().nonnegative(),
    maxExternalActions: z.number().int().nonnegative(),
  }),
  expiresAt: TimestampSchema,
  /** human-approval 时的 ApprovalCheckpoint 引用；auto-policy 为 null。 */
  approvalRef: z.string().min(1).nullable(),
  issuanceMode: z.enum(HARNESS_AUTHZ_ISSUANCE_MODE),
})
export type HarnessAuthorizationV1 = z.infer<typeof HarnessAuthorizationSchema>

// ============================================================
// 节点级结构化结果
// ============================================================

export const HARNESS_NODE_STATUS = ["success", "failed", "skipped", "blocked"] as const
export type HarnessNodeStatus = (typeof HARNESS_NODE_STATUS)[number]

export const HarnessNodeResultSchema = z.object({
  nodeId: IdSchema,
  status: z.enum(HARNESS_NODE_STATUS),
  output: PayloadSchema,
  /** 可溯源证据引用（evidenceRef 列表，不内联原文）。 */
  evidenceRefs: z.array(z.string()),
  metrics: z.object({
    durationMs: z.number().nonnegative().optional(),
  }).passthrough(),
  failureReason: z.string().nullable(),
})
export type HarnessNodeResultV1 = z.infer<typeof HarnessNodeResultSchema>

// ============================================================
// 四类收敛结果
// ============================================================

export const CONVERGENCE_OUTCOME = ["pass", "fail", "manual_review"] as const
export type ConvergenceOutcome = (typeof CONVERGENCE_OUTCOME)[number]

export const CONVERGENCE_DISPOSITION = ["complete", "blocked", "escalate"] as const
export type ConvergenceDisposition = (typeof CONVERGENCE_DISPOSITION)[number]

export const HarnessConvergenceResultSchema = z.object({
  schema: z.enum(CONVERGENCE_OUTCOME),
  evidence: z.enum(CONVERGENCE_OUTCOME),
  conflict: z.enum(CONVERGENCE_OUTCOME),
  policy: z.enum(CONVERGENCE_OUTCOME),
  /** 冲突清单（conflict=fail 时列出，禁止投票平均）。 */
  conflicts: z.array(
    z.object({
      nodeId: z.string(),
      field: z.string(),
      values: z.array(z.unknown()),
    }),
  ),
  disposition: z.enum(CONVERGENCE_DISPOSITION),
})
export type HarnessConvergenceResultV1 = z.infer<typeof HarnessConvergenceResultSchema>

// ============================================================
// 审计事件注册表
// ============================================================

export const HARNESS_AUDIT_EVENT = {
  PLAN_COMPILED: "harness.plan.compiled",
  PLAN_AUTHORIZED: "harness.plan.authorized",
  PLAN_REJECTED: "harness.plan.rejected",
  NODE_STARTED: "harness.node.started",
  NODE_COMPLETED: "harness.node.completed",
  NODE_FAILED: "harness.node.failed",
  CONVERGENCE_FAILED: "harness.convergence.failed",
  EXECUTION_RECEIPT_MISSING: "harness.execution.receipt_missing",
  EXECUTION_DEGRADED: "harness.execution.degraded",
} as const
export type HarnessAuditEvent = (typeof HARNESS_AUDIT_EVENT)[keyof typeof HARNESS_AUDIT_EVENT]

// ============================================================
// planHash（内容寻址，确定性）
// ============================================================

/** 稳定序列化：递归排序对象键，保证同内容同哈希。 */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`
}

/** 计算 planHash（覆盖除 planHash 外全部字段，SHA-256 前 16 位）。 */
export function computePlanHash(plan: Omit<HarnessPlanV1, "planHash">): string {
  const { planHash: _omitted, ...rest } = plan as HarnessPlanV1 & { planHash?: string }
  return createHash("sha256").update(stableStringify(rest)).digest("hex").slice(0, 16)
}
