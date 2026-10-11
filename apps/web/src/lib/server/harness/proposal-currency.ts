/**
 * proposal-currency.ts — 提案「时效性」守卫（v3.44.10-dev）
 *
 * 背景（用户实测事故）：同一智能体的多个绑定类提案（skill_binding / connector_policy）
 * 携带各自创建时刻的「全量最终列表」，批准/晋级顺序与创建顺序不一致时，后应用的
 * 过期提案会用旧快照覆盖新状态（实测：Notion MCP 解除挂载后，被先前创建的旧提案
 * 批准时把 Notion 重新写回 bindSkills，表现为「解除挂载无效」）。
 *
 * 规则：提案应用（审批钩子 / canary 晋级 / PATCH 兜底）前，必须校验该提案仍是
 * 该智能体同类型提案中「最新的未终态提案」；已被更新提案取代（superseded）或已
 * deprecated 的提案一律跳过应用。UI 的审批列表不展示 deprecated 提案，实践中
 * 不会再次流入应用路径。
 */
import { prisma } from "@/lib/prisma"

/** 视为「仍在流转」的提案状态（这些状态的同类型 newer 提案会使旧提案过期） */
const ACTIVE_PROPOSAL_STATUSES = ["draft", "pending", "approved", "canary", "active"] as const

export interface ProposalCurrencyInput {
  proposalDbId: string
  workspaceId: string
  proposalType: string
  agentId: string
}

export interface ProposalCurrencyResult {
  /** true = 可以应用；false = 已被更新的提案取代或已废弃，必须跳过 */
  applicable: boolean
  reason?: "superseded" | "deprecated" | "not_found"
  latestProposalId?: string
}

/**
 * 判定提案是否仍可应用：
 * 1. 提案状态为 deprecated → 不可应用；
 * 2. 存在同 workspace 同类型、作用于同一 agent、创建时间更新的流转中提案 → 不可应用。
 */
export async function checkProposalCurrency(input: ProposalCurrencyInput): Promise<ProposalCurrencyResult> {
  const proposal = await prisma.harnessProposal.findUnique({
    where: { id: input.proposalDbId },
    select: { id: true, status: true, createdAt: true },
  })
  if (!proposal) {
    return { applicable: false, reason: "not_found" }
  }
  if (proposal.status === "deprecated") {
    return { applicable: false, reason: "deprecated", latestProposalId: proposal.id }
  }

  // 同类型 + 流转中 + affectedAgents 含该 agent 的提案中，创建时间晚于本提案的最新一条
  const candidates = await prisma.harnessProposal.findMany({
    where: {
      workspaceId: input.workspaceId,
      proposalType: input.proposalType,
      status: { in: [...ACTIVE_PROPOSAL_STATUSES] },
      createdAt: { gt: proposal.createdAt },
      affectedAgents: { array_contains: input.agentId },
    },
    select: { id: true, createdAt: true },
    orderBy: { createdAt: "desc" },
    take: 1,
  })
  if (candidates.length > 0) {
    return { applicable: false, reason: "superseded", latestProposalId: candidates[0].id }
  }
  return { applicable: true }
}
