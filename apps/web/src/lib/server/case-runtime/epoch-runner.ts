/**
 * Case Epoch 执行（N4-3）
 *
 * 串联 N2（已解析能力选择）+ N3（compile/authorize/run）+ Checkpoint。
 * 只产 EpochResult，不推进 Case（状态推进由 Core 的 advanceCase 执行）。
 */
import type { HarnessNodeResultV1 } from "@orrix/agent-os/event-contracts"
import { compilePlan, type ResolvedCapability } from "../harness-plan/compiler"
import { validatePlan } from "../harness-plan/validate-plan"
import { authorizePlan } from "../harness-plan/authorize"
import { executePlan } from "../harness-plan/executor"
import { executeCapabilitySkill } from "../harness-plan/capability-executor"
import { buildCheckpoint, type CaseCheckpoint } from "./checkpoint-writer"
import {
  isKnowledgeRetrieval,
  parseRetrievalQuery,
  executeKnowledgeRetrieval,
} from "../knowledge/harness-bridge"

export interface EpochRunnerDeps {
  writeAudit: (eventType: string, payload: Record<string, unknown>) => Promise<void>
  now?: () => Date
}

export interface EpochResult {
  epochNo: number
  planId: string
  planHash: string
  completed: boolean
  checkpointId: string
  /** 完整 Checkpoint（含 frozenVersions/contextSnapshot），供编排层持久化。 */
  checkpoint: CaseCheckpoint
  nodeResults: HarnessNodeResultV1[]
  authorizationId: string
  executionId: string
}

/** 执行一轮 Epoch：编译 → 授权 → 执行（真实 skill 执行）→ Checkpoint。 */
export async function runEpoch(
  caseId: string,
  epochNo: number,
  taskId: string,
  selections: ResolvedCapability[],
  deps: EpochRunnerDeps,
): Promise<EpochResult> {
  const now = deps.now ?? (() => new Date())

  // 1. 编译（N3）
  const { plan } = compilePlan({
    taskId,
    workspaceId: "ws-1",
    policySnapshotVersion: "snap-1",
    packVersions: { "foreign-trade": "1.0.0" },
    selections,
  })

  // 2. 校验（N3）
  const validation = validatePlan({ plan })
  if (!validation.ok) {
    throw new Error(`PLAN_INVALID: ${validation.errors.map((e) => e.code).join(",")}`)
  }

  // 3. 授权（N3，低风险 auto-policy）
  const authz = await authorizePlan(plan, { workspaceId: "ws-1", actorId: "system" }, {
    createApprovalCheckpoint: async () => ({ checkpointId: `acp-${epochNo}` }),
    writeAudit: deps.writeAudit,
    now,
  })

  // 4. 执行（N3，真实 skill 执行）
  const executionId = `exec-${caseId}-${epochNo}`
  const executeResult = await executePlan(plan, authz, {
    executionId,
    actorId: "system",
    executeCapability: async (node) => {
      const entryRef = selections.find((s) => s.implementationId === node.implementationId)?.entryRef ?? ""
      // KB ↔ 1+N+1 桥接：知识检索能力走知识证据平面，其余走技能执行。
      if (isKnowledgeRetrieval(entryRef)) {
        return executeKnowledgeRetrieval(
          node,
          { workspaceId: "ws-1", actorId: "system" },
          {
            taskId,
            workflowRunId: executionId,
            policySnapshotVersion: "snap-1",
            query: parseRetrievalQuery(entryRef),
          },
        )
      }
      return executeCapabilitySkill(entryRef, node.nodeId)
    },
    executeAction: async () => ({ receipt: null }),
    checkApproval: async () => ({ approved: true }),
    writeAudit: deps.writeAudit,
    now,
  })

  // 5. Checkpoint（版本冻结）
  const checkpoint = buildCheckpoint({
    caseId,
    epochNo,
    frozenVersions: {
      capabilityVersions: plan.frozenVersions.capabilityVersions,
      packVersions: plan.frozenVersions.packVersions,
      promptVersions: plan.frozenVersions.promptVersions,
      schemaVersions: plan.frozenVersions.schemaVersions,
    },
    contextSnapshot: { taskId, nodeCount: plan.nodes.length },
  })

  return {
    epochNo,
    planId: plan.planId,
    planHash: plan.planHash,
    completed: executeResult.completed,
    checkpointId: checkpoint.checkpointId,
    checkpoint,
    nodeResults: executeResult.nodeResults,
    authorizationId: authz.authorizationId,
    executionId,
  }
}
