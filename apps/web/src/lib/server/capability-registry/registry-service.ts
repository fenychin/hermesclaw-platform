/**
 * ORRIX Capability Registry 写服务层（N1-2）
 *
 * 唯一契约蓝本：docs/contracts/orrix-capability-contract-v1.md
 * 设计备忘：docs/n1/registry-write-path-design.md（幂等键 / 审批流 / 审计双写 / resolve 范围）
 *
 * 写函数强制流水线（顺序不可变）：
 *   1. 校验（N0 validate* 纯函数，失败 400）
 *   2. 守卫（N0 守卫 + 本文件自实现守卫，抛错 422）
 *   3. 幂等检查（幂等键命中返回原结果，不重复写/审计）
 *   4. 权限检查（admin/owner；tenant-private 的 workspaceId 必须等于 ctx.workspaceId）
 *   5. DB 写入 + 审计双写（fail-closed，任一审计失败整体回滚 + AUDIT_WRITE_FAILED）
 *   6. 生命周期特殊规则（晋升走审批；任意→revoked 立即生效）
 *
 * 三域归属：Hermes Control Kernel 治理面（写路径仅经 Governance API，不触发任何 Edge 调用）。
 *
 * 关键偏差（相对 N1 Prompt，见 N1-1 设计备忘 §6）：
 *   - 校验复用 N0 手写 validate* 函数（非 zod schema；event-contracts 无 schema.ts）；
 *   - 自实现 assertCapabilityIdFormat / assertBindingNotLooserThanContract（N0 缺失）；
 *   - requestLifecycleTransition 增加第 4 个可选参数 detail，承载 revoked→draft 必填信息。
 */
import { prisma } from "@/lib/prisma"
import type { Prisma } from "@/generated/prisma-v3/client"
import { isAdmin, type WorkspaceRole } from "@/lib/workspace"
import {
  createApprovalCheckpoint,
  PROPOSAL_APPROVAL_EXPIRY_MS,
} from "@/lib/server/approval"
import { writeAuditLog } from "@/lib/server/audit"
import { tryGetWorkspaceActivePolicySnapshotVersion } from "@/lib/server/policy-snapshot-service"
import {
  validateCapabilityContract,
  validateCapabilityImplementation,
  validatePolicyBinding,
  assertImplementationWithinContract,
  assertLifecycleTransition,
  satisfiesContractRange,
  CapabilityContractError,
  ApprovalTriggerReason,
  type CapabilityContractV1,
  type CapabilityImplementationV1,
  type CapabilityPolicyBindingV1,
  type CapabilityLifecycle,
  type ValidationError,
} from "@orrix/agent-os/event-contracts"
import {
  auditedRegistryWrite,
  AuditWriteFailedError,
} from "./fail-closed-audit"

// ============================================================
// 服务端治理上下文（身份只来自服务端会话，禁止来自请求体）
// ============================================================

export interface GovernanceContext {
  /** 来自服务端会话的 workspaceId（N1 第 0 部分规则 8）。 */
  workspaceId: string
  /** 来自服务端会话的操作者 ID。 */
  actorId: string
  /** 来自服务端会话的角色（用于 admin/owner 权限检查）。 */
  role: WorkspaceRole
  /** 来自 policy-snapshot-service（fail-closed，非硬编码），非请求体。 */
  policySnapshotVersion: string
}

// ============================================================
// 结构化错误（路由层映射为 HTTP 状态码）
// ============================================================

export class RegistryServiceError extends Error {
  constructor(
    public readonly code: string,
    public readonly httpStatus: number,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message)
    this.name = "RegistryServiceError"
  }
}

/** 生命周期转换的附加信息（revoked→draft 必填）。 */
export interface LifecycleTransitionDetail {
  reason?: string
  /** revoked→draft 必填：新的 implementationVersion。 */
  newImplementationVersion?: string
  /** revoked→draft 必填：事故复盘引用。 */
  incidentReviewRef?: string
}

// ============================================================
// 自实现守卫（N0 缺失，落 service 层，不补进契约层）
// ============================================================

/** 授权等级序（L1 < L2 < L3 < L4），用于「只能收紧」比较。 */
const RISK_ORDER: Record<string, number> = { L1: 1, L2: 2, L3: 3, L4: 4 }

/** 自动化等级（L1-L4）→ 审批风险等级（low/medium/high/critical）映射。 */
const AUTOMATION_TO_RISK: Record<string, "low" | "medium" | "high" | "critical"> = {
  L1: "low",
  L2: "medium",
  L3: "high",
  L4: "critical",
}

/**
 * 校验 capabilityId 三段点分命名（契约 §4.1：<domain>.<noun>.<verb> 全小写）。
 * 至少三段，允许未来扩展更多段；禁止含实现/租户信息。
 */
export function assertCapabilityIdFormat(capabilityId: string): void {
  if (!/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*){2,}$/.test(capabilityId)) {
    throw new CapabilityContractError(
      `capabilityId 必须为全小写点分三段命名（如 trade.quote.generate），收到: ${capabilityId}`,
      "CAPABILITY_ID_FORMAT_INVALID",
    )
  }
}

/**
 * 校验 PolicyBinding 约束是 Contract/Implementation 的子集（只能收紧，不能放宽）。
 * 契约 §6 铁律：私有实现可替换实现，不可替换治理。
 */
export function assertBindingNotLooserThanContract(
  binding: CapabilityPolicyBindingV1,
  contract: CapabilityContractV1,
  impl: CapabilityImplementationV1,
): void {
  // 1. 风险上限不得高于契约
  const bindingRisk = RISK_ORDER[binding.constraints.maxRiskLevel] ?? 0
  const contractRisk = RISK_ORDER[contract.governance.riskCeiling] ?? 0
  if (bindingRisk > contractRisk) {
    throw new CapabilityContractError(
      `Binding maxRiskLevel=${binding.constraints.maxRiskLevel} 高于契约 riskCeiling=${contract.governance.riskCeiling}`,
      "RISK_CEILING_EXCEEDED",
    )
  }
  // 2. 外部写不得放宽实现声明
  if (binding.constraints.allowExternalWrite && !impl.permissions.externalWrite) {
    throw new CapabilityContractError(
      "Binding allowExternalWrite=true 放宽了实现 externalWrite=false",
      "TOOL_SCOPE_DENIED",
    )
  }
  // 3. 契约强制审批时，Binding 不得关闭审批
  if (contract.governance.approvalRequired && !binding.constraints.approvalRequired) {
    throw new CapabilityContractError(
      "契约 approvalRequired=true 时 Binding approvalRequired 不得为 false",
      "POLICY_DENIED",
    )
  }
  // 4. 成本上限不得放宽实现上限
  if (binding.constraints.maxCostUsd > impl.runtime.maxCostUsd) {
    throw new CapabilityContractError(
      `Binding maxCostUsd=${binding.constraints.maxCostUsd} 高于实现 maxCostUsd=${impl.runtime.maxCostUsd}`,
      "BUDGET_EXCEEDED",
    )
  }
}

// ============================================================
// 内部辅助
// ============================================================

function assertAdmin(ctx: GovernanceContext): void {
  if (!isAdmin(ctx.role)) {
    throw new RegistryServiceError(
      "CAPABILITY_FORBIDDEN",
      403,
      "写操作需要 admin/owner 角色",
    )
  }
}

/** 将校验失败转为结构化 400。 */
function throwValidation(code: string, errors: ValidationError[]): never {
  throw new RegistryServiceError(code, 400, "契约校验失败", errors)
}

/** 捕获守卫抛出的 CapabilityContractError，转为结构化 422。 */
function guard<T>(fn: () => T): T {
  try {
    return fn()
  } catch (e) {
    if (e instanceof CapabilityContractError) {
      throw new RegistryServiceError("CAPABILITY_GUARD_REJECTED", 422, e.message, {
        code: e.code,
      })
    }
    throw e
  }
}

/** 按 implementationId + workspace 隔离查询实现（模板级 null 或同 workspace 可读），取最新。 */
async function findImplementation(
  ctx: GovernanceContext,
  implementationId: string,
) {
  const impl = await prisma.orrixCapabilityImplementation.findFirst({
    where: {
      implementationId,
      OR: [{ workspaceId: null }, { workspaceId: ctx.workspaceId }],
    },
    orderBy: { createdAt: "desc" },
  })
  if (!impl) {
    // 与「无权可见」同响应，不泄露存在性（N1 第 0 部分规则 8）
    throw new RegistryServiceError("CAPABILITY_NOT_FOUND", 404, "能力实现不存在")
  }
  return impl
}

/** 查契约（capabilityId 语义全局唯一，模板级 null）。 */
async function findContract(capabilityId: string) {
  const contract = await prisma.orrixCapabilityContract.findFirst({
    where: { capabilityId },
    orderBy: { createdAt: "desc" },
  })
  if (!contract) {
    throw new RegistryServiceError("CAPABILITY_NOT_FOUND", 404, "能力契约不存在")
  }
  return contract
}

/**
 * 判断是否 Prisma 唯一约束冲突（P2002）。
 * 用于并发幂等兜底（N1-R2）：并发重复注册触发唯一约束时，转为幂等成功而非 500。
 * 幂等正确性由 DB 唯一约束保证（原子），事务外 findFirst 仅作快路径优化。
 */
function isUniqueConstraintError(e: unknown): boolean {
  return (
    typeof e === "object" &&
    e !== null &&
    "code" in e &&
    (e as { code?: unknown }).code === "P2002"
  )
}

// ============================================================
// 写函数
// ============================================================

/** 注册 Capability Contract（语义层，模板级 workspaceId=null）。 */
export async function registerContract(
  ctx: GovernanceContext,
  input: unknown,
): Promise<{ contractId: string }> {
  // 1. 校验
  const validation = validateCapabilityContract(input)
  if (!validation.ok) throwValidation("CAPABILITY_VALIDATION_FAILED", validation.errors)
  const contract = input as CapabilityContractV1

  // 2. 守卫
  guard(() => {
    assertCapabilityIdFormat(contract.capabilityId)
    if (contract.lifecycle !== "draft") {
      throw new CapabilityContractError(
        "新注册 Contract 必须以 draft 起始（晋升须走审批流）",
        "LIFECYCLE_INITIAL_DRAFT_REQUIRED",
      )
    }
  })

  // 3. 幂等检查（键 workspaceId:contract:capabilityId:contractVersion，workspaceId 恒 null）
  const existing = await prisma.orrixCapabilityContract.findFirst({
    where: {
      capabilityId: contract.capabilityId,
      contractVersion: contract.contractVersion,
    },
  })
  if (existing) return { contractId: contract.capabilityId }

  // 4. 权限检查
  assertAdmin(ctx)

  // 5. DB 写入 + 审计双写
  try {
    await auditedRegistryWrite(
      {
        workspaceId: ctx.workspaceId,
        actorId: ctx.actorId,
        audit: {
          eventType: "capability.contract.registered",
          capabilityId: contract.capabilityId,
          payload: {
            capabilityId: contract.capabilityId,
            contractVersion: contract.contractVersion,
            semanticOwner: contract.semanticOwner,
            lifecycle: contract.lifecycle,
          },
        },
        platform: {
          action: "capability.contract.registered",
          targetType: "capability",
          targetId: contract.capabilityId,
          detail: `注册能力契约 ${contract.capabilityId}@${contract.contractVersion}`,
          riskLevel: "low",
        },
      },
      async (tx) =>
        tx.orrixCapabilityContract.create({
          data: {
            workspaceId: null,
            capabilityId: contract.capabilityId,
            contractVersion: contract.contractVersion,
            payload: contract as unknown as Prisma.InputJsonValue,
            lifecycle: contract.lifecycle,
            createdBy: ctx.actorId,
          },
        }),
    )
  } catch (e) {
    if (e instanceof AuditWriteFailedError) {
      throw new RegistryServiceError("AUDIT_WRITE_FAILED", 500, e.message, { cause: e.cause })
    }
    if (isUniqueConstraintError(e)) {
      // 并发幂等（N1-R2）：同键已存在 → 幂等成功，不重复写/审计
      return { contractId: contract.capabilityId }
    }
    throw e
  }

  return { contractId: contract.capabilityId }
}

/** 注册 Capability Implementation（实现层）。 */
export async function registerImplementation(
  ctx: GovernanceContext,
  input: unknown,
): Promise<{ implementationId: string }> {
  // 1. 校验
  const validation = validateCapabilityImplementation(input)
  if (!validation.ok) throwValidation("CAPABILITY_VALIDATION_FAILED", validation.errors)
  const impl = input as CapabilityImplementationV1

  // 2. 守卫
  const contractRow = await findContract(impl.capabilityId)
  const contract = contractRow.payload as unknown as CapabilityContractV1
  guard(() => {
    assertCapabilityIdFormat(impl.capabilityId)
    assertImplementationWithinContract(contract, impl)
    if (!satisfiesContractRange(contract.contractVersion, impl.contractVersionRange)) {
      throw new CapabilityContractError(
        `implementation contractVersionRange=${impl.contractVersionRange} 不满足契约 ${contract.contractVersion}`,
        "CONTRACT_VERSION_MISMATCH",
      )
    }
    if (impl.lifecycle !== "draft") {
      throw new CapabilityContractError(
        "新注册 Implementation 必须以 draft 起始（晋升须走审批流）",
        "LIFECYCLE_INITIAL_DRAFT_REQUIRED",
      )
    }
  })

  // 3. 幂等检查
  const implWorkspaceId = impl.owner.type === "tenant-private" ? (impl.scope.workspaceId ?? ctx.workspaceId) : null
  const existing = await prisma.orrixCapabilityImplementation.findFirst({
    where: {
      workspaceId: implWorkspaceId,
      implementationId: impl.implementationId,
      implementationVersion: impl.implementationVersion,
    },
  })
  if (existing) return { implementationId: impl.implementationId }

  // 4. 权限检查
  assertAdmin(ctx)
  if (impl.owner.type === "tenant-private" && impl.scope.workspaceId !== ctx.workspaceId) {
    throw new RegistryServiceError(
      "CAPABILITY_GUARD_REJECTED",
      422,
      "tenant-private 实现的 workspaceId 必须等于当前 workspace",
    )
  }

  // 5. DB 写入 + 审计双写
  try {
    await auditedRegistryWrite(
      {
        workspaceId: ctx.workspaceId,
        actorId: ctx.actorId,
        audit: {
          eventType: "capability.implementation.registered",
          capabilityId: impl.capabilityId,
          implementationId: impl.implementationId,
          payload: {
            capabilityId: impl.capabilityId,
            implementationId: impl.implementationId,
            implementationVersion: impl.implementationVersion,
            ownerType: impl.owner.type,
            lifecycle: impl.lifecycle,
          },
        },
        platform: {
          action: "capability.implementation.registered",
          targetType: "capability",
          targetId: impl.implementationId,
          detail: `注册能力实现 ${impl.implementationId}@${impl.implementationVersion} (${impl.owner.type})`,
          riskLevel: "low",
        },
      },
      async (tx) =>
        tx.orrixCapabilityImplementation.create({
          data: {
            workspaceId: implWorkspaceId,
            implementationId: impl.implementationId,
            capabilityId: impl.capabilityId,
            contractVersionRange: impl.contractVersionRange,
            implementationVersion: impl.implementationVersion,
            ownerType: impl.owner.type,
            ownerId: impl.owner.ownerId,
            payload: impl as unknown as Prisma.InputJsonValue,
            lifecycle: impl.lifecycle,
            createdBy: ctx.actorId,
          },
        }),
    )
  } catch (e) {
    if (e instanceof AuditWriteFailedError) {
      throw new RegistryServiceError("AUDIT_WRITE_FAILED", 500, e.message, { cause: e.cause })
    }
    if (isUniqueConstraintError(e)) {
      // 并发幂等（N1-R2）：同键已存在 → 幂等成功，不重复写/审计
      return { implementationId: impl.implementationId }
    }
    throw e
  }

  return { implementationId: impl.implementationId }
}

/** 创建/更新 Policy Binding（只能收紧）。 */
export async function upsertBinding(
  ctx: GovernanceContext,
  implementationId: string,
  input: unknown,
): Promise<{ bindingId: string }> {
  // 1. 校验
  const validation = validatePolicyBinding(input)
  if (!validation.ok) throwValidation("CAPABILITY_VALIDATION_FAILED", validation.errors)
  const binding = input as CapabilityPolicyBindingV1

  // 2. 守卫
  const implRow = await findImplementation(ctx, implementationId)
  const impl = implRow.payload as unknown as CapabilityImplementationV1
  const contract = (await findContract(impl.capabilityId)).payload as unknown as CapabilityContractV1
  guard(() => {
    if (binding.workspaceId !== ctx.workspaceId) {
      throw new CapabilityContractError(
        "Binding workspaceId 必须等于当前 workspace（禁止跨 workspace 绑定）",
        "WORKSPACE_SCOPE_VIOLATION",
      )
    }
    if (binding.implementationId !== implementationId) {
      throw new CapabilityContractError(
        "Binding implementationId 与路径 implementationId 不一致",
        "SCHEMA_MISMATCH",
      )
    }
    assertBindingNotLooserThanContract(binding, contract, impl)
  })

  // 3. 幂等/upsert（键 workspaceId:binding:implementationId:policySnapshotVersion）
  const bindingKey = {
    workspaceId: ctx.workspaceId,
    implementationId,
    policySnapshotVersion: binding.policySnapshotVersion,
  }

  // 4. 权限检查
  assertAdmin(ctx)

  // 5. DB 写入 + 审计双写
  try {
    await auditedRegistryWrite(
      {
        workspaceId: ctx.workspaceId,
        actorId: ctx.actorId,
        audit: {
          eventType: "capability.policy_binding.upserted",
          capabilityId: impl.capabilityId,
          implementationId,
          payload: {
            implementationId,
            workspaceId: ctx.workspaceId,
            policySnapshotVersion: binding.policySnapshotVersion,
            priority: binding.priority,
            enabled: binding.enabled,
          },
        },
        platform: {
          action: "capability.policy_binding.upserted",
          targetType: "capability",
          targetId: implementationId,
          detail: `写入能力绑定 ${implementationId}（policySnapshot ${binding.policySnapshotVersion}）`,
          riskLevel: "low",
        },
      },
      async (tx) => {
        const existing = await tx.orrixCapabilityPolicyBinding.findUnique({
          where: {
            workspaceId_implementationId_policySnapshotVersion: bindingKey,
          },
        })
        if (existing) {
          return tx.orrixCapabilityPolicyBinding.update({
            where: { id: existing.id },
            data: {
              enabled: binding.enabled,
              priority: binding.priority,
              payload: binding as unknown as Prisma.InputJsonValue,
            },
          })
        }
        return tx.orrixCapabilityPolicyBinding.create({
          data: {
            workspaceId: ctx.workspaceId,
            implementationId,
            enabled: binding.enabled,
            priority: binding.priority,
            payload: binding as unknown as Prisma.InputJsonValue,
            policySnapshotVersion: binding.policySnapshotVersion,
            createdBy: ctx.actorId,
          },
        })
      },
    )
  } catch (e) {
    if (e instanceof AuditWriteFailedError) {
      throw new RegistryServiceError("AUDIT_WRITE_FAILED", 500, e.message, { cause: e.cause })
    }
    throw e
  }

  return { bindingId: `${ctx.workspaceId}:${implementationId}:${binding.policySnapshotVersion}` }
}

/**
 * 请求生命周期转换。
 * - 晋升/降级/恢复（draft→shadow / shadow→canary / canary→active / active→deprecated / revoked→draft）：
 *   创建审批单，返回 { approvalId }，状态不变；
 * - target=revoked：请改用 revokeCapability（立即生效，需 reason）。
 */
export async function requestLifecycleTransition(
  ctx: GovernanceContext,
  implementationId: string,
  target: CapabilityLifecycle,
  detail?: LifecycleTransitionDetail,
): Promise<{ approvalId: string } | { transitioned: true }> {
  const implRow = await findImplementation(ctx, implementationId)
  const impl = implRow.payload as unknown as CapabilityImplementationV1
  const from = implRow.lifecycle as CapabilityLifecycle

  // 2. 守卫：合法转换 + 权限 + revoked→draft 必填（先于 contract 查询，非法转换直接 422）
  guard(() => {
    assertLifecycleTransition(from, target)
    if (target === "revoked") {
      throw new CapabilityContractError(
        "撤销请使用 revokeCapability（立即生效，需 reason）",
        "LIFECYCLE_TRANSITION_INVALID",
      )
    }
    if (target === "draft" && from === "revoked") {
      if (!detail?.newImplementationVersion || !detail?.incidentReviewRef) {
        throw new CapabilityContractError(
          "revoked→draft 必须提供 newImplementationVersion 与 incidentReviewRef",
          "LIFECYCLE_TRANSITION_INVALID",
        )
      }
    }
  })
  assertAdmin(ctx)
  if (!ctx.policySnapshotVersion) {
    throw new RegistryServiceError(
      "CAPABILITY_GUARD_REJECTED",
      422,
      "生命周期转换需要有效 policySnapshotVersion（workspace 无 active policy snapshot）",
    )
  }
  const contract = (await findContract(impl.capabilityId)).payload as unknown as CapabilityContractV1

  // 能力域审计（fail-closed，先于审批单创建）
  try {
    await auditedRegistryWrite(
      {
        workspaceId: ctx.workspaceId,
        actorId: ctx.actorId,
        audit: {
          eventType: "capability.lifecycle.transition_requested",
          capabilityId: impl.capabilityId,
          implementationId,
          payload: {
            implementationId,
            capabilityId: impl.capabilityId,
            from,
            to: target,
            detail: detail ?? null,
          },
        },
        platform: {
          action: "capability.lifecycle.transition_requested",
          targetType: "capability",
          targetId: implementationId,
          detail: `请求能力生命周期转换 ${from} → ${target}`,
          riskLevel: "medium",
        },
      },
      async () => undefined,
    )
  } catch (e) {
    if (e instanceof AuditWriteFailedError) {
      throw new RegistryServiceError("AUDIT_WRITE_FAILED", 500, e.message, { cause: e.cause })
    }
    throw e
  }

  // 创建审批单（复用既有 approvals；禁用 AI 自动审批，强制人类审批，对齐契约 §5 Owner 审批）
  const checkpoint = await createApprovalCheckpoint(
    {
      workspaceId: ctx.workspaceId,
      triggerReason: ApprovalTriggerReason.CANARY_ACTIVATION,
      riskLevel: AUTOMATION_TO_RISK[contract.governance.riskCeiling] ?? "medium",
      automationLevel: contract.governance.riskCeiling,
      actionSummary: `能力 ${impl.capabilityId} 生命周期晋升 ${from} → ${target}`,
      inputSnapshot: {
        type: "capability.lifecycle.transition",
        implementationId,
        capabilityId: impl.capabilityId,
        from,
        to: target,
        detail: detail ?? null,
      },
      policySnapshotVersion: ctx.policySnapshotVersion,
      expiresAt: new Date(Date.now() + PROPOSAL_APPROVAL_EXPIRY_MS),
      creator: ctx.actorId,
    },
    {
      writeAuditLog: async (input) => {
        await writeAuditLog(input)
      },
      tryAiSafetyAutoApprove: undefined,
    },
  )

  return { approvalId: checkpoint.checkpointId }
}

/**
 * 审批通过后的实际状态迁移（由 decide 路由回调调用，N1-3 接线）。
 * 审批本身即授权，本函数不重复 admin 检查，但保持 workspace 隔离与生命周期合法性校验。
 */
export async function executeLifecycleTransition(
  ctx: GovernanceContext,
  implementationId: string,
  target: CapabilityLifecycle,
): Promise<void> {
  const implRow = await findImplementation(ctx, implementationId)
  const impl = implRow.payload as unknown as CapabilityImplementationV1
  const from = implRow.lifecycle as CapabilityLifecycle

  guard(() => assertLifecycleTransition(from, target))

  try {
    await auditedRegistryWrite(
      {
        workspaceId: ctx.workspaceId,
        actorId: ctx.actorId,
        audit: {
          eventType: "capability.lifecycle.transition_completed",
          capabilityId: impl.capabilityId,
          implementationId,
          payload: {
            implementationId,
            capabilityId: impl.capabilityId,
            from,
            to: target,
          },
        },
        platform: {
          action: "capability.lifecycle.transition_completed",
          targetType: "capability",
          targetId: implementationId,
          detail: `能力生命周期迁移完成 ${from} → ${target}`,
          riskLevel: "medium",
        },
      },
      async (tx) =>
        tx.orrixCapabilityImplementation.update({
          where: { id: implRow.id },
          data: {
            lifecycle: target,
            // 同步 payload.lifecycle，避免读端点返回 DB 列与 JSON 不一致
            payload: { ...impl, lifecycle: target } as unknown as Prisma.InputJsonValue,
          },
        }),
    )
  } catch (e) {
    if (e instanceof AuditWriteFailedError) {
      throw new RegistryServiceError("AUDIT_WRITE_FAILED", 500, e.message, { cause: e.cause })
    }
    throw e
  }
}

/** 立即撤销能力（任意→revoked），reason 必填，24h 内补审标记。 */
export async function revokeCapability(
  ctx: GovernanceContext,
  implementationId: string,
  reason: string,
): Promise<void> {
  if (!reason || !reason.trim()) {
    throw new RegistryServiceError("CAPABILITY_VALIDATION_FAILED", 400, "撤销原因 reason 必填")
  }

  const implRow = await findImplementation(ctx, implementationId)
  const impl = implRow.payload as unknown as CapabilityImplementationV1
  const from = implRow.lifecycle as CapabilityLifecycle

  guard(() => assertLifecycleTransition(from, "revoked"))
  assertAdmin(ctx)

  try {
    await auditedRegistryWrite(
      {
        workspaceId: ctx.workspaceId,
        actorId: ctx.actorId,
        audit: {
          eventType: "capability.revoked",
          capabilityId: impl.capabilityId,
          implementationId,
          payload: {
            implementationId,
            capabilityId: impl.capabilityId,
            from,
            to: "revoked",
            reason,
            needsPostApproval: true,
          },
        },
        platform: {
          action: "capability.revoked",
          targetType: "capability",
          targetId: implementationId,
          detail: `撤销能力 ${implementationId}: ${reason}`,
          riskLevel: "high",
          contextSnapshot: { from, reason, needsPostApproval: true },
        },
      },
      async (tx) =>
        tx.orrixCapabilityImplementation.update({
          where: { id: implRow.id },
          data: {
            lifecycle: "revoked",
            payload: { ...impl, lifecycle: "revoked" } as unknown as Prisma.InputJsonValue,
          },
        }),
    )
  } catch (e) {
    if (e instanceof AuditWriteFailedError) {
      throw new RegistryServiceError("AUDIT_WRITE_FAILED", 500, e.message, { cause: e.cause })
    }
    throw e
  }
}

// ============================================================
// 路由层辅助（N1-3 薄门卫使用）
// ============================================================

/**
 * 从服务端会话上下文组装 GovernanceContext（policySnapshotVersion 由
 * policy-snapshot-service fail-closed 读取，禁止来自请求体）。
 */
export async function buildGovernanceContext(input: {
  workspaceId: string
  actorId?: string
  role: WorkspaceRole
}): Promise<GovernanceContext> {
  // register/binding 不消费 policySnapshotVersion，用 tryGet 避免新 workspace 首次注册被阻塞；
  // requestLifecycleTransition 的审批单需要它，在其内部 fail-closed 检查。
  const policySnapshotVersion =
    (await tryGetWorkspaceActivePolicySnapshotVersion(input.workspaceId)) ?? ""
  return {
    workspaceId: input.workspaceId,
    actorId: input.actorId ?? "system",
    role: input.role,
    policySnapshotVersion,
  }
}

/** 将 Registry 服务层错误映射为结构化 HTTP 响应；非 Registry 错误返回 null。 */
export function toRegistryErrorResponse(e: unknown): Response | null {
  if (e instanceof RegistryServiceError) {
    return Response.json(
      { success: false, error: e.code, message: e.message, details: e.details },
      { status: e.httpStatus },
    )
  }
  return null
}
