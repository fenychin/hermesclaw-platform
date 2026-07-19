/**
 * agent-harness-service.ts — 智能体 Harness 快照列表服务
 *
 * D1 修复（2026-07-20）：
 *   将 /api/agents/[id]/harness 路由的内联查询逻辑提取为共享服务，
 *   供 /api/agents/[id]/harness 和 /api/brain/agents/[id]/harness 复用，
 *   避免代码重复，符合 §8.2 三域 Store 隔离的薄门卫设计。
 */
import { prisma } from "@/lib/prisma"

export interface SnapshotCanary {
  canaryId: string
  status: string
  trafficPercent: number
  startedAt: string
  endsAt: string
  promotedAt: string | null
  rolledBackAt: string | null
  rollbackReason: string | null
}

export interface SnapshotItem {
  snapshotId: string
  status: string
  snapshotType: string
  policySnapshotVersion: string
  createdAt: string
  createdBy: string
  restoredAt: string | null
  restoredBy: string | null
  summary: {
    skillCount: number
    connectorCount: number
    canDoCount: number
    cannotDoCount: number
    automationLevel: string
  }
  canary?: SnapshotCanary | null
}

/**
 * 列出指定 Agent 的 Harness 快照（含关联 Canary 信息）
 *
 * @param workspaceId 工作空间 ID（隔离边界）
 * @param agentId 智能体 ID
 * @returns 最近 20 条快照，按 createdAt desc 排序
 */
export async function listAgentHarnessSnapshots(
  workspaceId: string,
  agentId: string,
): Promise<SnapshotItem[]> {
  const snapshots = await prisma.harnessSnapshot.findMany({
    where: { agentId, workspaceId },
    orderBy: { createdAt: "desc" },
    take: 20,
  })

  // B8 修复：批量查询关联的 HarnessCanary（通过 proposalId 关联）
  const proposalIds = snapshots
    .map((s) => s.proposalId)
    .filter((id): id is string => Boolean(id))
  const canaries = proposalIds.length
    ? await prisma.harnessCanary.findMany({
        where: { proposalId: { in: proposalIds } },
      })
    : []
  const canaryByProposal = new Map(canaries.map((c) => [c.proposalId, c]))

  return snapshots.map((s) => {
    const config = (s.agentConfig ?? {}) as Record<string, unknown>
    const skillBindings = (s.skillBindings ?? []) as unknown[]
    const connectorBindings = (s.connectorBindings ?? []) as unknown[]
    const canDo = (config as { canDo?: unknown[] }).canDo ?? []
    const cannotDo = (config as { cannotDo?: unknown[] }).cannotDo ?? []
    const level = ((config as { automationLevel?: string }).automationLevel ?? "L2") as string

    const canaryRecord = s.proposalId ? canaryByProposal.get(s.proposalId) : undefined
    const canary: SnapshotCanary | null = canaryRecord
      ? {
          canaryId: canaryRecord.canaryId,
          status: canaryRecord.status,
          trafficPercent: canaryRecord.trafficPercent,
          startedAt: canaryRecord.startedAt.toISOString(),
          endsAt: canaryRecord.endsAt.toISOString(),
          promotedAt: canaryRecord.promotedAt?.toISOString() ?? null,
          rolledBackAt: canaryRecord.rolledBackAt?.toISOString() ?? null,
          rollbackReason: canaryRecord.rollbackReason ?? null,
        }
      : null

    return {
      snapshotId: s.snapshotId,
      status: s.status,
      snapshotType: s.snapshotType,
      policySnapshotVersion: s.policySnapshotVersion,
      createdAt: s.createdAt.toISOString(),
      createdBy: s.createdBy,
      restoredAt: s.restoredAt?.toISOString() ?? null,
      restoredBy: s.restoredBy ?? null,
      summary: {
        skillCount: Array.isArray(skillBindings) ? skillBindings.length : 0,
        connectorCount: Array.isArray(connectorBindings) ? connectorBindings.length : 0,
        canDoCount: Array.isArray(canDo) ? canDo.length : 0,
        cannotDoCount: Array.isArray(cannotDo) ? cannotDo.length : 0,
        automationLevel: level,
      },
      canary,
    }
  })
}
