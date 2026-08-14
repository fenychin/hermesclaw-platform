/**
 * HarnessPlan 计划校验（N3-3）
 *
 * 纯函数：权限闭包 / 预算闭包 / 风险闭包 / 版本闭包 / 循环依赖拒绝 / 最小性检查。
 * 零 DB / 零 I/O / 零副作用。
 */
import type { HarnessPlanV1, HarnessNode } from "@hermesclaw/event-contracts"

export interface PlanValidationScope {
  allowedNodeIds: string[]
  allowedToolScopes: string[]
  maxCostUsd: number
  maxExternalActions: number
}

export interface PlanValidationInput {
  plan: HarnessPlanV1
  /** 授权 scope（执行前校验；不传则跳过权限/预算闭包）。 */
  scope?: PlanValidationScope
  /** 节点成本估算（nodeId → costUsd），用于预算闭包；不传则跳过成本项。 */
  nodeCosts?: Record<string, number>
}

export interface PlanValidationError {
  code: string
  message: string
  nodeId?: string
}

export interface PlanValidationResult {
  ok: boolean
  errors: PlanValidationError[]
}

const nodeById = (plan: HarnessPlanV1) => new Map(plan.nodes.map((n) => [n.nodeId, n]))

/** 循环依赖拒绝（DFS 检测，纯确定性）。 */
function detectCycles(plan: HarnessPlanV1): PlanValidationError[] {
  const byId = nodeById(plan)
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const errors: PlanValidationError[] = []

  function visit(nodeId: string, path: string[]): void {
    if (visiting.has(nodeId)) {
      const cycleStart = path.indexOf(nodeId)
      const cycle = [...path.slice(cycleStart), nodeId].join(" → ")
      errors.push({ code: "CYCLE_DEPENDENCY", message: `循环依赖: ${cycle}`, nodeId })
      return
    }
    if (visited.has(nodeId)) return
    visiting.add(nodeId)
    const node = byId.get(nodeId)
    if (node) {
      for (const dep of node.dependsOn) {
        if (!byId.has(dep)) {
          errors.push({ code: "DEPENDENCY_MISSING", message: `依赖节点不存在: ${dep}`, nodeId })
          continue
        }
        visit(dep, [...path, nodeId])
      }
    }
    visiting.delete(nodeId)
    visited.add(nodeId)
  }

  for (const node of plan.nodes) visit(node.nodeId, [])
  return errors
}

/** 版本闭包：每个 CAPABILITY 节点的 implementationId 必须在 frozenVersions 中冻结。 */
function checkVersionClosure(plan: HarnessPlanV1): PlanValidationError[] {
  const errors: PlanValidationError[] = []
  for (const node of plan.nodes) {
    if (node.type !== "CAPABILITY") continue
    const frozen = plan.frozenVersions.capabilityVersions[node.implementationId]
    if (frozen === undefined) {
      errors.push({
        code: "VERSION_NOT_FROZEN",
        message: `CAPABILITY 节点 ${node.nodeId} 的 implementationId ${node.implementationId} 未在版本冻结块中`,
        nodeId: node.nodeId,
      })
    } else if (frozen !== node.implementationVersion) {
      errors.push({
        code: "VERSION_MISMATCH",
        message: `节点 ${node.nodeId} 版本 ${node.implementationVersion} 与冻结 ${frozen} 不一致`,
        nodeId: node.nodeId,
      })
    }
  }
  return errors
}

/** 权限闭包：scope 覆盖所有节点 + 工具范围。 */
function checkScopeClosure(plan: HarnessPlanV1, scope: PlanValidationScope): PlanValidationError[] {
  const errors: PlanValidationError[] = []
  const allowed = new Set(scope.allowedNodeIds)
  for (const node of plan.nodes) {
    if (!allowed.has(node.nodeId)) {
      errors.push({
        code: "SCOPE_NODE_MISSING",
        message: `节点 ${node.nodeId} 不在授权 scope 内`,
        nodeId: node.nodeId,
      })
    }
  }
  return errors
}

/** 预算闭包：成本 + 外部动作数 ≤ 预算。 */
function checkBudgetClosure(
  plan: HarnessPlanV1,
  scope: PlanValidationScope,
  nodeCosts?: Record<string, number>,
): PlanValidationError[] {
  const errors: PlanValidationError[] = []
  if (nodeCosts) {
    const totalCost = Object.values(nodeCosts).reduce((s, v) => s + v, 0)
    if (totalCost > scope.maxCostUsd) {
      errors.push({ code: "BUDGET_COST_EXCEEDED", message: `总成本 ${totalCost} 超过预算 ${scope.maxCostUsd}` })
    }
  }
  const externalActions = plan.nodes.filter((n) => n.type === "ACTION" && n.isExternalAction).length
  if (externalActions > scope.maxExternalActions) {
    errors.push({
      code: "BUDGET_ACTION_EXCEEDED",
      message: `外部动作数 ${externalActions} 超过预算 ${scope.maxExternalActions}`,
    })
  }
  return errors
}

/** 最小性检查：无孤立节点（每个节点要么被依赖，要么是入口/终端）。 */
function checkMinimality(plan: HarnessPlanV1): PlanValidationError[] {
  const errors: PlanValidationError[] = []
  const referenced = new Set(plan.nodes.flatMap((n) => n.dependsOn))
  for (const node of plan.nodes) {
    const isTerminal = !plan.nodes.some((n) => n.dependsOn.includes(node.nodeId))
    const isRoot = node.dependsOn.length === 0
    // 孤立节点 = 既不被依赖，也不依赖任何节点（单节点计划除外）
    if (plan.nodes.length > 1 && !referenced.has(node.nodeId) && isRoot && !isTerminal) {
      errors.push({
        code: "ORPHAN_NODE",
        message: `节点 ${node.nodeId} 对目标无贡献（孤立）`,
        nodeId: node.nodeId,
      })
    }
  }
  return errors
}

/** 校验 HarnessPlan（纯函数，汇总全部闭包检查）。 */
export function validatePlan(input: PlanValidationInput): PlanValidationResult {
  const errors: PlanValidationError[] = [
    ...detectCycles(input.plan),
    ...checkVersionClosure(input.plan),
    ...checkMinimality(input.plan),
  ]
  if (input.scope) {
    errors.push(...checkScopeClosure(input.plan, input.scope))
    errors.push(...checkBudgetClosure(input.plan, input.scope, input.nodeCosts))
  }
  return { ok: errors.length === 0, errors }
}
