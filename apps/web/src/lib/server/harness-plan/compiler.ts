/**
 * HarnessPlan 编译器（N3-3）
 *
 * 输入：任务标识 + 已解析的能力选择（ResolvedCapability，含版本/入口/输出 schema/风险/副作用）
 * 输出：HarnessPlanV1（任务级最小执行计划，版本冻结 + planHash）。
 *
 * 纯函数：零 DB / 零 I/O / 零副作用（不 import prisma/fetch/fs）。
 * Registry 读取（解析 implementation 版本/入口）由 N3-4 编排层完成，本文件只消费结果。
 * 确定性：节点 ID 由每次调用的局部计数器生成，同输入 → 同输出（含 planHash）。
 *
 * 编译规则（对齐 docs/n3/harness-plan-design.md §3 / §9）：
 *   - top-1           → 单 CAPABILITY 节点
 *   - top-2-cross-check → 双 CAPABILITY + 1 VALIDATOR（conflict 收敛）
 *   - minimal-dag     → 单 CAPABILITY 节点（DAG 结构编译推迟 N4，此处仅标记）
 *   - 高风险（external-write/irreversible 或 L3/L4 或 approvalRequired）→ 前置 APPROVAL_GATE
 */
import {
  computePlanHash,
  HARNESS_PLAN_VERSION,
  type HarnessPlanV1,
  type HarnessNode,
  type VersionFreezeBlock,
} from "@hermesclaw/event-contracts"

export type HarnessRiskCeiling = "L1" | "L2" | "L3" | "L4"
export type HarnessSideEffect = "none" | "proposal" | "external-write" | "irreversible"

/** 已解析的能力选择（编排层从 Registry 读取 implementation 详情后传入）。 */
export interface ResolvedCapability {
  capabilityId: string
  implementationId: string
  implementationVersion: string
  /** runtime.entryRef（如 industry-packs/foreign-trade/skills/inquiry-grade.yaml）。 */
  entryRef: string
  /** 能力契约 io.outputSchemaRef。 */
  outputSchemaRef: string
  mode: "top-1" | "top-2-cross-check" | "minimal-dag"
  riskCeiling: HarnessRiskCeiling
  sideEffect: HarnessSideEffect
  approvalRequired: boolean
  packId: string
}

export interface CompilerInput {
  taskId: string
  workspaceId: string
  policySnapshotVersion: string
  /** packId → packVersion。 */
  packVersions: Record<string, string>
  selections: ResolvedCapability[]
}

export interface CompilerOutput {
  plan: HarnessPlanV1
  /** 最小性检查剔除的选择（空选择被跳过）。 */
  removedNodes: Array<{ nodeId: string; reason: string }>
}

/** 高风险判定：外部写 / 不可逆 / 高风险等级 / 契约强制审批。 */
export function isHighRiskCapability(cap: ResolvedCapability): boolean {
  return (
    cap.sideEffect === "external-write" ||
    cap.sideEffect === "irreversible" ||
    cap.riskCeiling === "L3" ||
    cap.riskCeiling === "L4" ||
    cap.approvalRequired
  )
}

/** 能力实现风险 → 审批风险等级（对齐 registry-service 的 AUTOMATION_TO_RISK）。 */
const RISK_CEILING_TO_RISK: Record<HarnessRiskCeiling, "low" | "medium" | "high" | "critical"> = {
  L1: "low",
  L2: "medium",
  L3: "high",
  L4: "critical",
}

type NextId = (prefix: string) => string

/** 为单个能力选择生成节点（依赖上一节点）。 */
function compileSelection(cap: ResolvedCapability, dependsOn: string[], nextId: NextId): HarnessNode[] {
  if (cap.mode === "top-2-cross-check") {
    const implA = nextId("cap")
    const implB = nextId("cap")
    const validator = nextId("val")
    return [
      {
        type: "CAPABILITY",
        nodeId: implA,
        capabilityId: cap.capabilityId,
        implementationId: cap.implementationId,
        implementationVersion: cap.implementationVersion,
        inputRef: `capsule://${cap.capabilityId}`,
        outputSchemaRef: cap.outputSchemaRef,
        dependsOn: [...dependsOn],
      },
      {
        type: "CAPABILITY",
        nodeId: implB,
        capabilityId: cap.capabilityId,
        implementationId: `${cap.implementationId}.cross-check`,
        implementationVersion: cap.implementationVersion,
        inputRef: `capsule://${cap.capabilityId}`,
        outputSchemaRef: cap.outputSchemaRef,
        dependsOn: [...dependsOn],
      },
      {
        type: "VALIDATOR",
        nodeId: validator,
        convergenceTypes: ["conflict"],
        dependsOn: [implA, implB],
      },
    ]
  }

  // top-1 / minimal-dag：单 CAPABILITY 节点
  const capNodeId = nextId("cap")
  const capNode: HarnessNode = {
    type: "CAPABILITY",
    nodeId: capNodeId,
    capabilityId: cap.capabilityId,
    implementationId: cap.implementationId,
    implementationVersion: cap.implementationVersion,
    inputRef: `capsule://${cap.capabilityId}`,
    outputSchemaRef: cap.outputSchemaRef,
    dependsOn: [...dependsOn],
  }

  // 高风险 → 前置 APPROVAL_GATE（gate 依赖 cap 的前置，cap 依赖 gate）
  if (isHighRiskCapability(cap)) {
    const gateId = nextId("gate")
    const gate: HarnessNode = {
      type: "APPROVAL_GATE",
      nodeId: gateId,
      requiredRiskLevel: RISK_CEILING_TO_RISK[cap.riskCeiling],
      approvalCheckpointId: null,
      dependsOn: [...dependsOn],
    }
    return [gate, { ...capNode, dependsOn: [gateId] }]
  }

  return [capNode]
}

/** 编译 HarnessPlan（纯函数，确定性）。 */
export function compilePlan(input: CompilerInput): CompilerOutput {
  let counter = 0
  const nextId: NextId = (prefix) => `${prefix}-${++counter}`

  const nodes: HarnessNode[] = []
  const removedNodes: Array<{ nodeId: string; reason: string }> = []
  const capabilityVersions: Record<string, string> = {}
  let lastNodeId: string | null = null

  for (const cap of input.selections) {
    if (!cap.implementationId || !cap.implementationVersion) {
      removedNodes.push({ nodeId: cap.capabilityId, reason: "EMPTY_SELECTION" })
      continue
    }
    capabilityVersions[cap.implementationId] = cap.implementationVersion

    const deps = lastNodeId ? [lastNodeId] : []
    const compiled = compileSelection(cap, deps, nextId)
    nodes.push(...compiled)
    lastNodeId = compiled[compiled.length - 1].nodeId
  }

  const frozenVersions: VersionFreezeBlock = {
    capabilityVersions,
    packVersions: { ...input.packVersions },
    promptVersions: {},
    schemaVersions: {},
  }

  const maxRisk = input.selections.reduce<HarnessRiskCeiling>(
    (max, c) => (c.riskCeiling > max ? c.riskCeiling : max),
    "L1",
  )
  const hasGate = nodes.some((n) => n.type === "APPROVAL_GATE")

  const plan: HarnessPlanV1 = {
    version: HARNESS_PLAN_VERSION,
    planId: `plan-${input.taskId}`,
    taskId: input.taskId,
    workspaceId: input.workspaceId,
    policySnapshotVersion: input.policySnapshotVersion,
    frozenVersions,
    nodes,
    budget: { maxCostUsd: 10, maxExternalActions: 3 },
    risk: RISK_CEILING_TO_RISK[maxRisk],
    approvalGateRequired: hasGate,
    planHash: "",
  }
  plan.planHash = computePlanHash(plan)

  return { plan, removedNodes }
}
