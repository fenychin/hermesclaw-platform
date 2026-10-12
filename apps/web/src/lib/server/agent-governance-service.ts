/**
 * agent-governance-service.ts — 智能体治理状态聚合服务
 *
 * D1 修复（2026-07-20）：
 *   将 /api/agents/[id]/governance 路由的内联聚合逻辑提取为共享服务，
 *   供 /api/agents/[id]/governance 和 /api/brain/agents/[id]/governance 复用，
 *   避免代码重复，符合 §8.2 三域 Store 隔离的薄门卫设计。
 */
import { prisma } from "@/lib/prisma"
import { getLatestSnapshot } from "@/lib/server/harness-snapshot"
import { mapAutomationToAuditRisk } from "@/types"

export interface GovernanceBundle {
  agent: {
    id: string
    name: string
    role: string
    status: string
    automationLevel: string
    harnessVersion: string
  }
  harnessStatus: string
  riskLevel: string
  latestSnapshot: {
    snapshotId: string
    snapshotType: string
    status: string
    policySnapshotVersion: string
    createdAt: string
    summary: {
      skillCount: number
      connectorCount: number
      automationLevel: string
    }
  } | null
  activeCanary: {
    canaryId: string
    proposalId: string
    status: string
    trafficPercent: number
    errorRate?: number
    successRate?: number
    startedAt: string
    endsAt: string
  } | null
  recentProposals: Array<{
    proposalId: string
    title: string
    status: string
    severity: string
    proposalType: string
    createdAt: string
  }>
  recentAuditLogs: Array<{
    id: string
    action: string
    detail: string | null
    riskLevel: string | null
    status: string
    createdAt: string
  }>
  recentWorkflowRuns: Array<{
    runId: string
    workflowId: string
    status: string
    triggerType: string
    errorMessage: string | null
    startedAt: string | null
    completedAt: string | null
    durationMs: number | null
  }>
  bindings: {
    skillCount: number
    connectorCount: number
    skillNames: string[]
    connectorNames: string[]
  }
}

function parseJsonArray(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function extractCanaryMetrics(metrics: unknown): { errorRate?: number; successRate?: number } {
  if (!metrics || typeof metrics !== "object") return {}
  const m = metrics as Record<string, unknown>
  const result: { errorRate?: number; successRate?: number } = {}
  if (typeof m.errorRate === "number") result.errorRate = m.errorRate
  if (typeof m.successRate === "number") result.successRate = m.successRate
  return result
}

/**
 * 聚合指定 Agent 的完整治理视图
 *
 * @param workspaceId 工作空间 ID（隔离边界）
 * @param agentId 智能体 ID
 * @returns GovernanceBundle 包含 agent / harnessStatus / riskLevel / latestSnapshot / activeCanary / recentProposals / recentAuditLogs / recentWorkflowRuns / bindings
 */
export async function getAgentGovernanceBundle(
  workspaceId: string,
  agentId: string,
): Promise<GovernanceBundle> {
  const agent = await prisma.agent.findUnique({
    where: { id: agentId, workspaceId },
  })
  if (!agent) {
    throw new Error("智能体不存在")
  }

  const [
    allProposalsRaw,
    latestSnapshot,
    activeCanary,
    recentProposals,
    recentAuditLogs,
    recentWorkflowRuns,
  ] = await Promise.all([
    prisma.harnessProposal.findMany({
      where: { workspaceId },
      orderBy: { createdAt: "desc" },
      take: 5,
    }),
    getLatestSnapshot(workspaceId, agentId),
    prisma.harnessCanary.findFirst({
      where: {
        agentId,
        workspaceId,
        status: { in: ["running", "promoting", "rolling-back"] },
      },
      orderBy: { startedAt: "desc" },
    }),
    (async () => {
      const all = await prisma.harnessProposal.findMany({
        where: { workspaceId },
        orderBy: { createdAt: "desc" },
        take: 10,
      })
      return all.filter((p) => {
        try {
          const ids: unknown = JSON.parse((p.affectedAgents as string) ?? "[]")
          return Array.isArray(ids) && ids.includes(agentId)
        } catch {
          return false
        }
      }).slice(0, 3)
    })(),
    prisma.auditLog.findMany({
      where: {
        targetId: agentId,
        targetType: "agent",
        workspaceId,
      },
      orderBy: { createdAt: "desc" },
      take: 3,
      select: {
        id: true,
        action: true,
        detail: true,
        riskLevel: true,
        status: true,
        createdAt: true,
      },
    }),
    prisma.workflowRun.findMany({
      where: { agentId, workspaceId },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: {
        runId: true,
        workflowId: true,
        status: true,
        triggerType: true,
        errorMessage: true,
        startedAt: true,
        completedAt: true,
        durationMs: true,
      },
    }),
  ])

  const latestProposal = allProposalsRaw.find((p) => {
    try {
      const ids: unknown = JSON.parse((p.affectedAgents as string) ?? "[]")
      return Array.isArray(ids) && ids.includes(agentId)
    } catch {
      return false
    }
  })

  const harnessStatus = (latestProposal?.status as string) ?? "none"
  const riskLevel =
    (latestProposal?.severity as string) ??
    mapAutomationToAuditRisk(
      (agent.automationLevel as Parameters<typeof mapAutomationToAuditRisk>[0]) ?? "L2",
    )

  const bindSkillIds = parseJsonArray(agent.bindSkills)
  const bindConnectorIds = parseJsonArray(agent.bindConnectors)

  let skillNames: string[] = []
  let connectorNames: string[] = []

  if (bindSkillIds.length > 0) {
    const skills = await prisma.skill.findMany({
      where: { id: { in: bindSkillIds }, workspaceId },
      select: { name: true },
    })
    skillNames = skills.map((s) => s.name)
  }
  if (bindConnectorIds.length > 0) {
    const connectors = await prisma.connector.findMany({
      where: { id: { in: bindConnectorIds }, workspaceId },
      select: { name: true },
    })
    connectorNames = connectors.map((c) => c.name)
  }

  const canaryMetrics = activeCanary?.observationMetrics
    ? extractCanaryMetrics(activeCanary.observationMetrics)
    : {}

  return {
    agent: {
      id: agent.id,
      name: agent.name,
      role: agent.role,
      status: agent.status,
      automationLevel: agent.automationLevel,
      harnessVersion: agent.harnessVersion,
    },
    harnessStatus,
    riskLevel,
    latestSnapshot: latestSnapshot
      ? {
          snapshotId: latestSnapshot.snapshotId,
          snapshotType: latestSnapshot.snapshotType,
          status: latestSnapshot.status,
          policySnapshotVersion: latestSnapshot.policySnapshotVersion,
          createdAt: latestSnapshot.createdAt.toISOString(),
          summary: {
            skillCount: Array.isArray(latestSnapshot.skillBindings)
              ? latestSnapshot.skillBindings.length
              : 0,
            connectorCount: Array.isArray(latestSnapshot.connectorBindings)
              ? latestSnapshot.connectorBindings.length
              : 0,
            automationLevel:
              ((latestSnapshot.agentConfig as Record<string, unknown>)?.automationLevel as string) ??
              "L2",
          },
        }
      : null,
    activeCanary: activeCanary
      ? {
          canaryId: activeCanary.canaryId,
          proposalId: activeCanary.proposalId,
          status: activeCanary.status,
          trafficPercent: activeCanary.trafficPercent,
          ...canaryMetrics,
          startedAt: activeCanary.startedAt.toISOString(),
          endsAt: activeCanary.endsAt.toISOString(),
        }
      : null,
    recentProposals: recentProposals.map((p) => ({
      proposalId: p.proposalId,
      title: p.title,
      status: p.status,
      severity: p.severity,
      proposalType: p.proposalType,
      createdAt: p.createdAt.toISOString(),
    })),
    recentAuditLogs: recentAuditLogs.map((l) => ({
      id: l.id,
      action: l.action,
      detail: l.detail,
      riskLevel: l.riskLevel,
      status: l.status,
      createdAt: l.createdAt.toISOString(),
    })),
    recentWorkflowRuns: recentWorkflowRuns.map((r) => ({
      runId: r.runId,
      workflowId: r.workflowId,
      status: r.status,
      triggerType: r.triggerType,
      errorMessage: r.errorMessage,
      startedAt: r.startedAt?.toISOString() ?? null,
      completedAt: r.completedAt?.toISOString() ?? null,
      durationMs: r.durationMs,
    })),
    bindings: {
      skillCount: bindSkillIds.length,
      connectorCount: bindConnectorIds.length,
      skillNames,
      connectorNames,
    },
  }
}
