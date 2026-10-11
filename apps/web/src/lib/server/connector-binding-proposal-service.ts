/**
 * connector-binding-proposal-service.ts — 批量连接器绑定提案服务
 *
 * D3 修复（2026-07-20）：
 *   将 /api/agents/[id]/connectors PUT 路由的提案创建逻辑提取为共享服务，
 *   供 /api/agents/[id]/connectors 和 /api/brain/agents/[id]/connectors 复用，
 *   避免代码重复，符合 §8.2 三域 Store 隔离的薄门卫设计。
 *
 * 设计依据：AGENTS.md §4 Harness 治理闭环 + CLAUDE.md §2.3 Runtime-First Evolution
 *   连接器变更必须经审批生效，禁止 PATCH /api/agents/[id] 直写 bindConnectors
 */
import { prisma } from "@/lib/prisma"
import { createAuditEntry, updateAuditEntry, writeAuditLog } from "@/lib/server/audit"
import {
  ApprovalTriggerReason,
  AuditAction,
  ProposalTriggerReason,
} from "@orrix/agent-os/event-contracts"
import {
  createApprovalCheckpoint,
  PROPOSAL_APPROVAL_EXPIRY_MS,
} from "@/lib/server/approval"
import { ApiResponse } from "@/lib/server/api-response"
import { SYSTEM_WORKSPACE_ID } from "@/lib/server/system-workspace"
import type { Prisma } from "@/generated/prisma-v3/client"
import crypto from "crypto"

export interface ConnectorBindingPatch {
  connectorId: string
  enabled: boolean
}

export interface ConnectorBindingProposalResult {
  ok: true
  data: {
    proposalId: string
    checkpointId: string
    addedCount: number
    removedCount: number
    finalConnectorIds: string[]
  }
}

export interface ConnectorBindingProposalError {
  ok: false
  response: Response
}

/**
 * 复合 ID 容错解析智能体（与 /api/brain/agents/[id] GET 路由的回退策略对齐）：
 * 内建/行业包智能体迁移后统一挂系统工作区 ws-system，而用户被路由到独立
 * ws-user-* 沙箱时，URL 形如 `default:agent-00X`（或裸 agent-00X），按
 * { id, workspaceId } 精确匹配会 404。回退顺序：精确匹配 →
 * `default:${bareId}`@ws-system → 裸 id@ws-system。
 */
async function resolveAgentForBinding(workspaceId: string, agentId: string) {
  const agent = await prisma.agent.findUnique({
    where: { id: agentId, workspaceId },
  })
  if (agent) return agent

  const bareId = agentId.includes(":")
    ? agentId.slice(agentId.indexOf(":") + 1)
    : agentId
  if (!bareId) return null
  return (
    (await prisma.agent.findUnique({
      where: { id: `default:${bareId}`, workspaceId: SYSTEM_WORKSPACE_ID },
    })) ??
    (await prisma.agent.findUnique({
      where: { id: bareId, workspaceId: SYSTEM_WORKSPACE_ID },
    }))
  )
}

/**
 * 为批量连接器绑定变更创建 HarnessProposal + ApprovalCheckpoint
 *
 * @param workspaceId 工作空间 ID（隔离边界）
 * @param agentId 智能体 ID
 * @param actor 操作者
 * @param patches 绑定变更数组
 */
export async function createConnectorBindingProposal(
  workspaceId: string,
  agentId: string,
  actor: string,
  patches: ConnectorBindingPatch[],
): Promise<ConnectorBindingProposalResult | ConnectorBindingProposalError> {
  // 1. 验证 Agent 存在性（含复合 ID 容错回退）
  const agent = await resolveAgentForBinding(workspaceId, agentId)
  if (!agent) {
    return {
      ok: false,
      response: ApiResponse.error("智能体不存在", 404),
    }
  }

  // 2. 计算最终绑定列表
  let currentBoundIds: string[] = []
  try {
    currentBoundIds = JSON.parse(agent.bindConnectors || "[]")
  } catch {
    currentBoundIds = []
  }

  const boundSet = new Set<string>(currentBoundIds)
  for (const patch of patches) {
    if (typeof patch !== "object" || !patch.connectorId) {
      return {
        ok: false,
        response: ApiResponse.error("绑定配置格式错误", 400),
      }
    }
    if (patch.enabled) {
      boundSet.add(patch.connectorId)
    } else {
      boundSet.delete(patch.connectorId)
    }
  }
  const finalConnectorIds = Array.from(boundSet)

  const addedCount = finalConnectorIds.filter(
    (id) => !currentBoundIds.includes(id),
  ).length
  const removedCount = currentBoundIds.filter(
    (id) => !finalConnectorIds.includes(id),
  ).length

  // 3. 二阶段审计：预记录 pending
  const auditEntry = await createAuditEntry({
    actor,
    action: AuditAction.CONNECTOR_BIND_PROPOSAL,
    targetType: "proposal",
    targetId: "pending",
    detail: `提交智能体「${agent.name}」的连接器绑定变更提案`,
    riskLevel: "medium",
    workspaceId,
    automationLevel: "L3",
    triggeredBy: "user",
  })

  try {
    // 4. 创建 HarnessProposal（proposalType=connector_policy）
    const proposalId = `HEP-${Date.now()}`
    const proposalDbId = crypto.randomUUID()

    const proposal = await prisma.harnessProposal.create({
      data: {
        id: proposalDbId,
        proposalId,
        workspaceId,
        title: `修改智能体「${agent.name}」的连接器绑定`,
        severity: "medium",
        proposalType: "connector_policy",
        triggeredBy: "manual",
        triggerReason: ProposalTriggerReason.CONNECTOR_BINDING_MANUAL,
        problemStatement: `智能体 ${agent.name} 需要重新绑定连接器`,
        evidence: JSON.stringify([
          "用户在智能体编辑器中手动提交连接器变更",
        ]),
        proposedChange: {
          targetComponent: "连接器策略",
          description: `将智能体「${agent.name}」的连接器绑定修改为 ${finalConnectorIds.length} 个`,
          riskLevel: "medium",
          automationLevel: "L3",
          agentId: agent.id,
          connectorBindings: finalConnectorIds,
          addedCount,
          removedCount,
        },
        requiresHumanApproval: true,
        estimatedImpact: "更新智能体可用连接器范围，影响外部动作能力",
        affectedAgents: JSON.stringify([agent.id]),
        rollbackPlan: "审批拒绝后自动恢复原 bindConnectors 字段",
        status: "draft",
        previousSnapshot: {
          agentId: agent.id,
          bindConnectors: currentBoundIds,
          harnessVersion: agent.harnessVersion,
        },
      },
    })

    // 5. 创建 ApprovalCheckpoint（acp- 前缀租约）
    const checkpointId = `acp-${crypto.randomUUID()}`
    await createApprovalCheckpoint({
      checkpointId,
      proposalId: proposal.id,
      workspaceId: proposal.workspaceId,
      triggerReason: ApprovalTriggerReason.MANUAL_ESCALATION,
      riskLevel: "medium",
      automationLevel: "L3",
      actionSummary: `修改智能体连接器绑定待审批：${proposal.title}`,
      inputSnapshot: {
        proposalId: proposal.id,
        agentId: agent.id,
        proposedConnectors: finalConnectorIds,
        checkpointId,
      },
      policySnapshotVersion: agent.harnessVersion || "1.0.0",
      expiresAt: new Date(Date.now() + PROPOSAL_APPROVAL_EXPIRY_MS),
      creator: actor,
    } as Parameters<typeof createApprovalCheckpoint>[0])

    await updateAuditEntry({
      auditId: auditEntry.auditId,
      status: "success",
      detail: `连接器绑定提案已创建：${proposal.proposalId}（+${addedCount} / -${removedCount}）`,
    })

    return {
      ok: true,
      data: {
        proposalId: proposal.proposalId,
        checkpointId,
        addedCount,
        removedCount,
        finalConnectorIds,
      },
    }
  } catch (err: unknown) {
    await updateAuditEntry({
      auditId: auditEntry.auditId,
      status: "failed",
      detail: err instanceof Error ? err.message : "未知错误",
    })
    return {
      ok: false,
      response: ApiResponse.error(
        `提交连接器绑定变更提案失败: ${err instanceof Error ? err.message : "未知错误"}`,
        500,
      ),
    }
  }
}

/**
 * 查询智能体当前连接器绑定 + pending 提案（供 GET 路由复用）
 */
export async function getAgentConnectorBindings(
  workspaceId: string,
  agentId: string,
) {
  const agent = await resolveAgentForBinding(workspaceId, agentId)
  if (!agent) {
    return null
  }

  let connectorIds: string[] = []
  try {
    const parsed = JSON.parse(agent.bindConnectors || "[]")
    if (Array.isArray(parsed)) connectorIds = parsed
  } catch {
    connectorIds = []
  }

  const pendingProposals = await prisma.harnessProposal.findMany({
    where: {
      workspaceId,
      proposalType: "connector_policy",
      status: { in: ["draft", "pending"] },
    },
    select: {
      proposalId: true,
      status: true,
      proposedChange: true,
      createdAt: true,
    },
    take: 10,
    orderBy: { createdAt: "desc" },
  })

  return { connectors: connectorIds, pendingProposals }
}

/**
 * 连接器绑定的闭环「应用」层（v3.44.08-dev 修复）。
 *
 * 修复前断点：createConnectorBindingProposal 只创建 HarnessProposal + ApprovalCheckpoint，
 * 审批通过后没有任何代码把 proposedChange.connectorBindings 落盘到 Agent.bindConnectors，
 * 导致「提案已批准但绑定永不生效」。
 *
 * 现在供两条路径调用（均幂等）：
 *   1. approval.ts decideApprovalCheckpoint 审批通过钩子 applyConnectorBindingByApproval
 *      （经 applyConnectorBindingProposalDecision，写 connector.binding.applied 审计）
 *   2. harness-proposal-service.ts applyProposalChangesIfAny 的 connector_policy 分支
 *      （canary 晋级 / 提案激活路径，事务内执行）
 */

/** 提案状态黑名单：处于这些状态时禁止应用（rolled-back/expired 由回滚路径负责还原） */
const CONNECTOR_BINDING_BLOCKED_STATUSES = new Set(["rejected", "rolled_back", "deprecated"])

export interface ConnectorBindingApplyOutcome {
  applied: boolean
  /** not_found / not_connector_policy / blocked_status / malformed_payload / agent_missing */
  reason?: string
  proposalId?: string
}

/**
 * 把最终绑定列表落盘到 Agent.bindConnectors，并同步 Connector.usedByAgents 反向索引
 * （与 rollback.ts 的恢复路径对称：增量增删，而非全量重建）。
 *
 * 必须在事务内调用（tx 由调用方提供），本函数不写审计（审计在调用方落，
 * 避免事务回滚后审计孤行）。
 */
export async function applyConnectorBindingsToAgent(
  tx: Prisma.TransactionClient,
  opts: { workspaceId: string; agentId: string; connectorIds: string[] },
): Promise<void> {
  const agent = await tx.agent.findUnique({
    where: { id: opts.agentId },
    select: { bindConnectors: true },
  })
  if (!agent) {
    throw new Error(`applyConnectorBindingsToAgent: 智能体不存在（${opts.agentId}）`)
  }

  let previousIds: string[] = []
  try {
    const parsed = JSON.parse(agent.bindConnectors || "[]")
    if (Array.isArray(parsed)) {
      previousIds = parsed.filter((v): v is string => typeof v === "string")
    }
  } catch {
    previousIds = []
  }

  const finalIds = Array.from(
    new Set(opts.connectorIds.filter((v): v is string => typeof v === "string")),
  )

  // 1. 落盘绑定真源：Agent.bindConnectors
  await tx.agent.update({
    where: { id: opts.agentId },
    data: { bindConnectors: JSON.stringify(finalIds) },
  })

  // 2. 同步 Connector.usedByAgents 反向索引（affected = 旧 ∪ 新 的差集部分）
  const added = finalIds.filter((id) => !previousIds.includes(id))
  const removed = previousIds.filter((id) => !finalIds.includes(id))
  const affected = Array.from(new Set([...added, ...removed]))
  if (affected.length === 0) return

  const connectors = await tx.connector.findMany({
    where: { id: { in: affected } },
    select: { id: true, usedByAgents: true },
  })
  for (const conn of connectors) {
    let usedBy: string[] = []
    try {
      const parsed = JSON.parse(conn.usedByAgents || "[]")
      if (Array.isArray(parsed)) {
        usedBy = parsed.filter((v): v is string => typeof v === "string")
      }
    } catch {
      usedBy = []
    }
    const next = new Set(usedBy)
    if (added.includes(conn.id)) next.add(opts.agentId)
    if (removed.includes(conn.id)) next.delete(opts.agentId)
    await tx.connector.update({
      where: { id: conn.id },
      data: { usedByAgents: JSON.stringify(Array.from(next)) },
    })
  }
}

/**
 * 审批通过后应用 connector_policy（连接器绑定）提案。
 *
 * - 仅当提案存在、类型为 connector_policy 且状态未被阻断时生效
 * - checkpoint 决策（approved）是人工授权的最终事实，提案状态仅作回滚保护
 *   （decide 路由的 triggerCanary 钩子会把 draft/pending 推进到 approved，
 *   钩子链顺序保证本函数执行时提案状态已推进；极端降级路径下仍允许应用）
 * - 写 connector.binding.applied 审计（顶层 workspaceId/targetType/targetId 关联，§3.5）
 */
export async function applyConnectorBindingProposalDecision(
  proposalRef: string,
  workspaceId: string,
  decidedBy: string,
): Promise<ConnectorBindingApplyOutcome> {
  const proposal = await prisma.harnessProposal.findFirst({
    where: { OR: [{ id: proposalRef }, { proposalId: proposalRef }], workspaceId },
  })
  if (!proposal) {
    return { applied: false, reason: "not_found" }
  }
  if (proposal.proposalType !== "connector_policy") {
    return { applied: false, reason: "not_connector_policy" }
  }
  if (CONNECTOR_BINDING_BLOCKED_STATUSES.has(proposal.status)) {
    return { applied: false, reason: "blocked_status", proposalId: proposal.proposalId }
  }

  let change: { agentId?: unknown; connectorBindings?: unknown } | null = null
  try {
    const raw =
      typeof proposal.proposedChange === "string"
        ? JSON.parse(proposal.proposedChange)
        : proposal.proposedChange
    if (raw && typeof raw === "object") change = raw
  } catch {
    change = null
  }

  const agentId = typeof change?.agentId === "string" ? change.agentId : null
  const connectorBindings = Array.isArray(change?.connectorBindings)
    ? (change?.connectorBindings as unknown[])
    : null
  if (!agentId || !connectorBindings) {
    return { applied: false, reason: "malformed_payload", proposalId: proposal.proposalId }
  }
  const finalIds = connectorBindings.filter((v): v is string => typeof v === "string")

  // v3.44.10-dev 提案时效性守卫：已被更新的同类型提案取代 / 已 deprecated 的提案禁止应用
  {
    const { checkProposalCurrency } = await import("./harness/proposal-currency")
    const currency = await checkProposalCurrency({
      proposalDbId: proposal.id,
      workspaceId,
      proposalType: "connector_policy",
      agentId,
    })
    if (!currency.applicable) {
      return { applied: false, reason: currency.reason ?? "superseded", proposalId: proposal.proposalId }
    }
  }

  await prisma.$transaction(async (tx) => {
    await applyConnectorBindingsToAgent(tx, {
      workspaceId,
      agentId,
      connectorIds: finalIds,
    })
  })

  await writeAuditLog({
    actor: decidedBy,
    action: AuditAction.CONNECTOR_BINDING_APPLIED,
    targetType: "agent",
    targetId: agentId,
    workspaceId,
    riskLevel: "medium",
    triggeredBy: "user",
    detail: `连接器绑定提案 ${proposal.proposalId} 审批通过，绑定已生效（共 ${finalIds.length} 个连接器）`,
    contextSnapshot: {
      proposalDbId: proposal.id,
      proposalId: proposal.proposalId,
      agentId,
      connectorIds: finalIds,
    },
  })

  return { applied: true, proposalId: proposal.proposalId }
}
