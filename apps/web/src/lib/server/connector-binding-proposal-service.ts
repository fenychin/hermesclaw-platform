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
import { createAuditEntry, updateAuditEntry } from "@/lib/server/audit"
import { ApprovalTriggerReason, ProposalTriggerReason } from "@orrix/agent-os/event-contracts"
import {
  createApprovalCheckpoint,
  PROPOSAL_APPROVAL_EXPIRY_MS,
} from "@/lib/server/approval"
import { ApiResponse } from "@/lib/server/api-response"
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
  // 1. 验证 Agent 存在性
  const agent = await prisma.agent.findUnique({
    where: { id: agentId, workspaceId },
  })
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
    action: "connector.bind.proposal",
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
  const agent = await prisma.agent.findUnique({
    where: { id: agentId, workspaceId },
    select: { bindConnectors: true, name: true },
  })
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
