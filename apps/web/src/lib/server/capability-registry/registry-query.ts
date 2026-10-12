/**
 * ORRIX Capability Registry 只读查询层（N1-3）
 *
 * N0 未交付 server 只读 repository，本文件承载 /api/v2/capabilities 只读路由的
 * 全部查询逻辑（ROUTE_CONVENTION §2 禁止 route 直接操作 prisma）。
 *
 * 三域归属：Hermes Control Kernel 治理面只读查询，不触发任何 Edge 调用。
 * Workspace 隔离：模板级（workspaceId=null）与同 workspace 记录可读；跨 workspace
 * 记录不可读、不可引用、不泄露存在性（N1 第 0 部分规则 8）。
 */
import { prisma } from "@/lib/prisma"
import { RegistryServiceError } from "./registry-service"
import {
  satisfiesContractRange,
  type CapabilityContractV1,
  type CapabilityImplementationV1,
  type CapabilityPolicyBindingV1,
  type CapabilityRuntimeStatusV1,
  type CapabilityCandidateSet,
  type CapabilityExclusionCode,
  type CapabilityLifecycle,
} from "@orrix/agent-os/event-contracts"
import { selectCapabilities, type CandidateWithObservation, type SelectContext } from "./selector/selector"
import type { SelectorWeights } from "./selector/factors"
import { writeRouteAudit } from "./route-audit"

export interface QueryContext {
  workspaceId: string
  policySnapshotVersion: string
  /** N2-3 新增：路由审计操作者（来自服务端会话，禁止来自请求体）。 */
  actorId?: string
  /** N2-3 新增：任务标识（来自 TaskEnvelope，可选）。 */
  taskId?: string
  traceId?: string
}

/** 详情查询结果（[id] 支持 capabilityId 或 implementationId，歧义时返回选择列表）。 */
export type CapabilityLookupResult =
  | {
      kind: "contract"
      contract: CapabilityContractV1
      lifecycle: CapabilityLifecycle
      implementations: CapabilityImplementationV1[]
    }
  | {
      kind: "implementation"
      implementation: CapabilityImplementationV1
      contract: CapabilityContractV1
      lifecycle: CapabilityLifecycle
      runtimeStatus: CapabilityRuntimeStatusV1 | null
    }
  | {
      kind: "ambiguous"
      choices: { capabilityId: string; implementationId: string }[]
    }

/** 发现查询过滤条件。 */
export interface CapabilityListFilters {
  domain?: string
  intentTag?: string
  caseType?: string
  lifecycle?: string
  capabilityId?: string
}

/** workspace 隔离查询条件（模板级 null + 同 workspace 可读）。 */
function workspaceScope(workspaceId: string) {
  return { OR: [{ workspaceId: null }, { workspaceId: workspaceId }] }
}

function castContract(payload: unknown): CapabilityContractV1 {
  return payload as CapabilityContractV1
}
function castImpl(payload: unknown): CapabilityImplementationV1 {
  return payload as CapabilityImplementationV1
}
function castStatus(payload: unknown): CapabilityRuntimeStatusV1 {
  return payload as CapabilityRuntimeStatusV1
}
function castBinding(payload: unknown): CapabilityPolicyBindingV1 {
  return payload as CapabilityPolicyBindingV1
}

/** 发现查询：按 domain / intentTag / caseType / lifecycle / capabilityId 过滤 Contract。 */
export async function listCapabilities(
  ctx: QueryContext,
  filters: CapabilityListFilters = {},
): Promise<CapabilityContractV1[]> {
  const rows = await prisma.orrixCapabilityContract.findMany({
    where: {
      ...workspaceScope(ctx.workspaceId),
      ...(filters.capabilityId ? { capabilityId: filters.capabilityId } : {}),
      ...(filters.lifecycle ? { lifecycle: filters.lifecycle } : {}),
    },
    orderBy: { createdAt: "desc" },
  })

  return rows
    .map((r) => ({ contract: castContract(r.payload), lifecycle: r.lifecycle as CapabilityLifecycle }))
    // 顶层字段无法覆盖的 domain / intentTag / caseType（payload JSON）在内存过滤
    .filter(({ contract, lifecycle }) => {
      if (filters.domain && !contract.discovery.domain.includes(filters.domain)) return false
      if (filters.intentTag && !contract.discovery.intentTags.includes(filters.intentTag)) return false
      if (
        filters.caseType &&
        contract.discovery.caseTypes.length > 0 &&
        !contract.discovery.caseTypes.includes(filters.caseType)
      ) {
        return false
      }
      return true
    })
    .map(({ contract }) => contract)
}

/** 详情查询（[id] 支持 capabilityId / implementationId，歧义返回选择列表）。 */
export async function getCapability(ctx: QueryContext, id: string): Promise<CapabilityLookupResult> {
  const contractRow = await prisma.orrixCapabilityContract.findFirst({
    where: { capabilityId: id, ...workspaceScope(ctx.workspaceId) },
  })
  const implRow = await prisma.orrixCapabilityImplementation.findFirst({
    where: { implementationId: id, ...workspaceScope(ctx.workspaceId) },
  })

  // 歧义：id 同时命中契约与实现（不同实体）
  if (contractRow && implRow) {
    return {
      kind: "ambiguous",
      choices: [
        { capabilityId: contractRow.capabilityId, implementationId: implRow.implementationId },
      ],
    }
  }

  if (contractRow) {
    const impls = await prisma.orrixCapabilityImplementation.findMany({
      where: { capabilityId: id, ...workspaceScope(ctx.workspaceId) },
      orderBy: { createdAt: "desc" },
    })
    return {
      kind: "contract",
      contract: castContract(contractRow.payload),
      lifecycle: contractRow.lifecycle as CapabilityLifecycle,
      implementations: impls.map((r) => castImpl(r.payload)),
    }
  }

  if (implRow) {
    const contract = await prisma.orrixCapabilityContract.findFirst({
      where: { capabilityId: implRow.capabilityId, ...workspaceScope(ctx.workspaceId) },
    })
    if (!contract) {
      throw new RegistryServiceError("CAPABILITY_NOT_FOUND", 404, "能力实现关联的契约不存在")
    }
    const statusRow = await prisma.orrixCapabilityRuntimeStatus.findFirst({
      where: { implementationId: id, ...workspaceScope(ctx.workspaceId) },
      orderBy: { observedAt: "desc" },
    })
    return {
      kind: "implementation",
      implementation: castImpl(implRow.payload),
      contract: castContract(contract.payload),
      lifecycle: implRow.lifecycle as CapabilityLifecycle,
      runtimeStatus: statusRow ? castStatus(statusRow.payload) : null,
    }
  }

  // 与「无权可见」同响应：404 不泄露存在性（N1 第 0 部分规则 8）
  throw new RegistryServiceError("CAPABILITY_NOT_FOUND", 404, "能力不存在")
}

/** 查询某实现的 PolicyBinding 列表。 */
export async function listBindings(
  ctx: QueryContext,
  implementationId: string,
): Promise<CapabilityPolicyBindingV1[]> {
  const rows = await prisma.orrixCapabilityPolicyBinding.findMany({
    where: { implementationId, workspaceId: ctx.workspaceId },
    orderBy: { priority: "asc" },
  })
  return rows.map((r) => castBinding(r.payload))
}

/** resolve 的可选参数（N2-3）。 */
export interface ResolveOptions {
  /** TaskEnvelope 意图提示（capabilityHints / intent tags），用于 match 因子。 */
  hints?: string[]
  /** selector.enabled=false 时降级回 N1 纯过滤直通。默认 true（配置读取点，N2 暂用默认）。 */
  selectorEnabled?: boolean
  /** 权重覆盖（供配置层 / 测试注入，非法则回退默认）。 */
  selectorWeights?: Partial<SelectorWeights> | null
}

/**
 * 只读资格预览 + 稀疏选择（N2-3）：
 * 确定性资格过滤（N1）→ Selector 评分/排序/选择 → 填充 score/scoreBreakdown/selected
 * → 写路由审计（best-effort，不阻断只读响应）。
 */
export async function resolveCapabilities(
  ctx: QueryContext,
  capabilityId: string,
  caseType?: string,
  options: ResolveOptions = {},
): Promise<CapabilityCandidateSet> {
  const contractRow = await prisma.orrixCapabilityContract.findFirst({
    where: { capabilityId, ...workspaceScope(ctx.workspaceId) },
  })
  if (!contractRow) {
    throw new RegistryServiceError("CAPABILITY_NOT_FOUND", 404, "能力契约不存在")
  }
  const contract = castContract(contractRow.payload)

  const implRows = await prisma.orrixCapabilityImplementation.findMany({
    where: { capabilityId, ...workspaceScope(ctx.workspaceId) },
    orderBy: { createdAt: "desc" },
  })

  // N1-R3：批量查最新 RuntimeStatus（单次 findMany + IN，替代逐实现 findFirst 的 N+1）
  const implIds = implRows.map((r) => r.implementationId)
  const latestStatusByImpl = new Map<string, CapabilityRuntimeStatusV1>()
  if (implIds.length > 0) {
    const statusRows = await prisma.orrixCapabilityRuntimeStatus.findMany({
      where: { implementationId: { in: implIds }, ...workspaceScope(ctx.workspaceId) },
      orderBy: { observedAt: "desc" },
    })
    for (const s of statusRows) {
      if (!latestStatusByImpl.has(s.implementationId)) {
        latestStatusByImpl.set(s.implementationId, castStatus(s.payload))
      }
    }
  }

  const candidates: CandidateWithObservation[] = implRows.map((row) => {
    const impl = castImpl(row.payload)
    const exclusions: CapabilityExclusionCode[] = []

    // 1. lifecycle 可选性（N1-1 §5：draft/shadow/revoked 不可选，canary/active 可选）
    const lifecycle = row.lifecycle as CapabilityLifecycle
    if (lifecycle !== "canary" && lifecycle !== "active") {
      exclusions.push("LIFECYCLE_NOT_SELECTABLE")
    }
    // 2. workspace 作用域（tenant-private 必须为当前 workspace）
    if (impl.scope.workspaceId !== null && impl.scope.workspaceId !== ctx.workspaceId) {
      exclusions.push("WORKSPACE_SCOPE_VIOLATION")
    }
    // 3. contract range
    if (!satisfiesContractRange(contract.contractVersion, impl.contractVersionRange)) {
      exclusions.push("CONTRACT_VERSION_MISMATCH")
    }
    // N1-R4：caseType 过滤（契约 discovery.caseTypes 非空且不含 caseType → POLICY_DENIED）
    if (
      caseType &&
      contract.discovery.caseTypes.length > 0 &&
      !contract.discovery.caseTypes.includes(caseType)
    ) {
      exclusions.push("POLICY_DENIED")
    }

    // 4. 健康状态 + 5. 熔断状态（最新 RuntimeStatus，批量查询结果）
    const status = latestStatusByImpl.get(impl.implementationId) ?? null
    if (status) {
      if (status.availability === "unavailable" || status.availability === "quarantined") {
        exclusions.push("UNHEALTHY")
      }
      if (status.circuitBreaker.state === "open") {
        exclusions.push("CIRCUIT_OPEN")
      }
    }

    return {
      implementationId: impl.implementationId,
      impl,
      status,
      eligible: exclusions.length === 0,
      exclusionReasons: exclusions,
    }
  })

  // Selector 评分/排序/选择
  const selectCtx: SelectContext = {
    taskId: ctx.taskId ?? "",
    traceId: ctx.traceId ?? "",
    capabilityId,
    policySnapshotVersion: ctx.policySnapshotVersion,
    contract,
    hints: options.hints ?? [],
    candidates,
    weights: options.selectorWeights ?? null,
    enabled: options.selectorEnabled ?? true,
  }
  const result = selectCapabilities(selectCtx)

  // 路由审计（best-effort，read-path 不阻断）
  const actorId = ctx.actorId ?? "system"
  for (const c of candidates.filter((x) => !x.eligible)) {
    await writeRouteAudit({
      workspaceId: ctx.workspaceId,
      actorId,
      event: {
        eventType: "capability.route.candidate_excluded",
        capabilityId,
        implementationId: c.implementationId,
        payload: {
          capabilityId,
          taskId: selectCtx.taskId,
          traceId: selectCtx.traceId,
          implementationId: c.implementationId,
          exclusionReasons: c.exclusionReasons,
          policySnapshotVersion: ctx.policySnapshotVersion,
        },
      },
    })
  }

  const selected = result.candidateSet.selected
  if (selected) {
    const selectedCandidate = result.candidateSet.candidates.find(
      (c) => c.implementationId === selected.implementationId,
    )
    await writeRouteAudit({
      workspaceId: ctx.workspaceId,
      actorId,
      event: {
        eventType: "capability.route.selected",
        capabilityId,
        implementationId: selected.implementationId,
        payload: {
          capabilityId,
          taskId: selectCtx.taskId,
          traceId: selectCtx.traceId,
          selectedImplementationId: selected.implementationId,
          mode: selected.mode,
          reason: selected.reason,
          score: selectedCandidate?.score ?? null,
          scoreBreakdown: selectedCandidate?.scoreBreakdown ?? null,
          estimated: result.estimatedImplementationIds.includes(selected.implementationId),
          policySnapshotVersion: ctx.policySnapshotVersion,
          candidatesCount: result.candidateSet.candidates.length,
          eligibleCount: result.candidateSet.candidates.filter((c) => c.eligible).length,
          excludedCount: result.candidateSet.candidates.filter((c) => !c.eligible).length,
          weightSource: result.weightSource,
          degraded: result.degraded,
        },
      },
    })
  }

  return result.candidateSet
}

/** Scorecard 最小版：返回 evaluationProfileRef + 当前滚动指标，无计算逻辑。 */
export async function getScorecard(ctx: QueryContext, implementationId: string) {
  const implRow = await prisma.orrixCapabilityImplementation.findFirst({
    where: { implementationId, ...workspaceScope(ctx.workspaceId) },
  })
  if (!implRow) {
    throw new RegistryServiceError("CAPABILITY_NOT_FOUND", 404, "能力实现不存在")
  }
  const impl = castImpl(implRow.payload)
  const statusRow = await prisma.orrixCapabilityRuntimeStatus.findFirst({
    where: { implementationId, ...workspaceScope(ctx.workspaceId) },
    orderBy: { observedAt: "desc" },
  })
  return {
    implementationId,
    evaluationProfileRef: impl.quality.evaluationProfileRef,
    rollingWindow: statusRow ? castStatus(statusRow.payload).rollingWindow : null,
  }
}
