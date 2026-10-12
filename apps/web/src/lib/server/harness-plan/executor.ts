/**
 * HarnessPlan 执行桥接（N3-4，编排层）
 *
 * 按依赖顺序执行四类节点（CAPABILITY / VALIDATOR / APPROVAL_GATE / ACTION），
 * 写节点级审计，ACTION 节点回执验证，维护 ID 链可回溯：
 *   taskId → planId → authorizationId → executionId → receiptId
 *
 * fail-fast：APPROVAL_GATE 拒绝 / 节点失败时终止执行，下游节点标记 skipped
 * （docs/n3/harness-plan-design.md §3「拒绝即终止」、§7「收敛失败不产出完成态」）。
 *
 * 依赖通过 DI 注入（禁止本文件直接 import prisma / connector / skill 执行器）；
 * CAPABILITY/ACTION/APPROVAL_GATE 的真实执行接线在 apps/web 层注入。
 */
import type {
  HarnessPlanV1,
  HarnessAuthorizationV1,
  HarnessNode,
  HarnessNodeResultV1,
  ActionReceipt,
} from "@orrix/agent-os/event-contracts"
import { HARNESS_AUDIT_EVENT } from "@orrix/agent-os/event-contracts"
import { verifyAuthorization } from "./authorize"
import { verifyActionReceipt } from "./receipt-verify"
import { validatePlan } from "./validate-plan"
import { convergeAll, type ConvergeConfig } from "./converge"

export interface ExecuteNodeContext {
  workspaceId: string
  actorId: string
  /** 上游节点结果（按 nodeId）。 */
  upstream: Map<string, HarnessNodeResultV1>
}

export interface ExecutorDeps {
  executionId: string
  actorId?: string
  executeCapability: (node: Extract<HarnessNode, { type: "CAPABILITY" }>, ctx: ExecuteNodeContext) => Promise<HarnessNodeResultV1>
  executeAction: (
    node: Extract<HarnessNode, { type: "ACTION" }>,
    ctx: ExecuteNodeContext,
  ) => Promise<{ receipt: ActionReceipt | null; connectorId?: string; idempotencyKey?: string }>
  checkApproval: (node: Extract<HarnessNode, { type: "APPROVAL_GATE" }>, ctx: ExecuteNodeContext) => Promise<{ approved: boolean; reason?: string }>
  /** 收敛配置（VALIDATOR 节点使用，由调用方按能力契约注入）。 */
  convergeConfig?: ConvergeConfig
  /** 审计写（外部写路径 fail-closed，复用 N1 封装）。 */
  writeAudit: (eventType: string, payload: Record<string, unknown>) => Promise<void>
  now?: () => Date
}

export interface ExecutePlanResult {
  executionId: string
  nodeResults: HarnessNodeResultV1[]
  /** 是否全部节点成功（含 ACTION 回执验证通过 + 收敛通过）。 */
  completed: boolean
  /** 收敛结果（VALIDATOR 节点产出的冲突/收敛汇总，简单取最后一个 VALIDATOR 结果）。 */
  convergence: HarnessNodeResultV1 | null
}

/** 拓扑序：依赖先于被依赖节点（Kahn 算法，确定性）。 */
export function topologicalSort(nodes: HarnessNode[]): HarnessNode[] {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]))
  const indegree = new Map<string, number>()
  for (const n of nodes) indegree.set(n.nodeId, 0)
  for (const n of nodes) {
    for (const dep of n.dependsOn) {
      if (byId.has(dep)) indegree.set(n.nodeId, (indegree.get(n.nodeId) ?? 0) + 1)
    }
  }
  const ready = nodes.filter((n) => (indegree.get(n.nodeId) ?? 0) === 0)
  const sorted: HarnessNode[] = []
  while (ready.length > 0) {
    const node = ready.shift()!
    sorted.push(node)
    for (const other of nodes) {
      if (other.dependsOn.includes(node.nodeId)) {
        indegree.set(other.nodeId, (indegree.get(other.nodeId) ?? 1) - 1)
        if (indegree.get(other.nodeId) === 0) ready.push(other)
      }
    }
  }
  return sorted
}

function skipped(nodeId: string, reason: string): HarnessNodeResultV1 {
  return { nodeId, status: "skipped", output: {}, evidenceRefs: [], metrics: {}, failureReason: reason }
}

/** 执行 HarnessPlan（编排层，DI 注入执行原语）。 */
export async function executePlan(
  plan: HarnessPlanV1,
  authz: HarnessAuthorizationV1,
  deps: ExecutorDeps,
): Promise<ExecutePlanResult> {
  const now = deps.now ?? (() => new Date())
  const actorId = deps.actorId ?? "system"

  const authzCheck = verifyAuthorization(authz, plan, now())
  if (!authzCheck.ok) {
    await deps.writeAudit(HARNESS_AUDIT_EVENT.PLAN_REJECTED, {
      planId: plan.planId,
      authorizationId: authz.authorizationId,
      reason: authzCheck.reason,
    })
    return { executionId: deps.executionId, nodeResults: [], completed: false, convergence: null }
  }

  // F8：执行前校验计划（循环依赖 / 版本闭包 / 最小性）
  const planValidation = validatePlan({ plan })
  if (!planValidation.ok) {
    await deps.writeAudit(HARNESS_AUDIT_EVENT.PLAN_REJECTED, {
      planId: plan.planId,
      authorizationId: authz.authorizationId,
      reason: planValidation.errors.map((e) => e.code).join(","),
    })
    return { executionId: deps.executionId, nodeResults: [], completed: false, convergence: null }
  }

  const sorted = topologicalSort(plan.nodes)
  const results = new Map<string, HarnessNodeResultV1>()
  const ctx: ExecuteNodeContext = { workspaceId: plan.workspaceId, actorId, upstream: results }

  let completed = true
  let convergence: HarnessNodeResultV1 | null = null

  for (let i = 0; i < sorted.length; i++) {
    const node = sorted[i]
    await deps.writeAudit(HARNESS_AUDIT_EVENT.NODE_STARTED, {
      planId: plan.planId,
      executionId: deps.executionId,
      nodeId: node.nodeId,
      nodeType: node.type,
    })

    let result: HarnessNodeResultV1
    try {
      if (node.type === "CAPABILITY") {
        result = await deps.executeCapability(node, ctx)
      } else if (node.type === "ACTION") {
        const { receipt, connectorId, idempotencyKey } = await deps.executeAction(node, ctx)
        const verified = verifyActionReceipt(receipt, { taskId: plan.taskId, connectorId, idempotencyKey })
        if (!verified.ok) {
          await deps.writeAudit(HARNESS_AUDIT_EVENT.EXECUTION_RECEIPT_MISSING, {
            planId: plan.planId,
            executionId: deps.executionId,
            nodeId: node.nodeId,
            code: verified.code,
            reason: verified.reason,
          })
          result = {
            nodeId: node.nodeId,
            status: "failed",
            output: {},
            evidenceRefs: [],
            metrics: {},
            failureReason: `${verified.code}: ${verified.reason}`,
          }
        } else {
          result = {
            nodeId: node.nodeId,
            status: "success",
            output: { receiptId: verified.receipt.receiptId },
            evidenceRefs: [verified.receipt.receiptId],
            metrics: { durationMs: verified.receipt.durationMs },
            failureReason: null,
          }
        }
      } else if (node.type === "APPROVAL_GATE") {
        const { approved, reason } = await deps.checkApproval(node, ctx)
        result = approved
          ? { nodeId: node.nodeId, status: "success", output: { approved: true }, evidenceRefs: [], metrics: {}, failureReason: null }
          : { nodeId: node.nodeId, status: "blocked", output: {}, evidenceRefs: [], metrics: {}, failureReason: reason ?? "APPROVAL_REJECTED" }
      } else {
        // F5：VALIDATOR 节点真正执行收敛（上游结果 + 注入的收敛配置）
        if (deps.convergeConfig) {
          const upstreamResults = node.dependsOn.map((id) => results.get(id)).filter((r): r is HarnessNodeResultV1 => !!r)
          const conv = convergeAll(upstreamResults, deps.convergeConfig)
          const converged = conv.disposition === "complete"
          result = {
            nodeId: node.nodeId,
            status: converged ? "success" : "failed",
            output: { convergence: conv },
            evidenceRefs: [],
            metrics: {},
            failureReason: converged ? null : `CONVERGENCE_${conv.disposition}`,
          }
          convergence = result
        } else {
          result = { nodeId: node.nodeId, status: "success", output: { validatedNodeIds: node.dependsOn }, evidenceRefs: [], metrics: {}, failureReason: null }
          convergence = result
        }
      }
    } catch (e) {
      result = {
        nodeId: node.nodeId,
        status: "failed",
        output: {},
        evidenceRefs: [],
        metrics: {},
        failureReason: e instanceof Error ? e.message : "NODE_EXECUTION_ERROR",
      }
    }

    results.set(node.nodeId, result)

    if (result.status === "success") {
      await deps.writeAudit(HARNESS_AUDIT_EVENT.NODE_COMPLETED, {
        planId: plan.planId,
        executionId: deps.executionId,
        nodeId: node.nodeId,
        nodeType: node.type,
        receiptIds: result.evidenceRefs,
      })
    } else {
      completed = false
      await deps.writeAudit(HARNESS_AUDIT_EVENT.NODE_FAILED, {
        planId: plan.planId,
        executionId: deps.executionId,
        nodeId: node.nodeId,
        nodeType: node.type,
        failureReason: result.failureReason,
      })

      // F1：fail-fast —— 审批拒绝 / 节点失败即终止，下游标记 skipped
      for (let j = i + 1; j < sorted.length; j++) {
        const downstream = sorted[j]
        results.set(downstream.nodeId, skipped(downstream.nodeId, `UPSTREAM_${node.nodeId}_${result.status}`))
      }
      break
    }
  }

  return {
    executionId: deps.executionId,
    nodeResults: [...results.values()],
    completed,
    convergence,
  }
}
