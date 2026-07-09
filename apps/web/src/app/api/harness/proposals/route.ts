import { ApiResponse } from '@/lib/server/api-response'; import { prisma } from '@/lib/prisma'
import { withRBAC, type RouteContext } from '@/lib/server/api-handler'
import type { WorkspaceContext } from '@/lib/workspace'
import { HarnessProposalSchema } from '@hermesclaw/event-contracts'

function safeJsonParse(v: unknown) {
  if (v == null) return v;
  if (typeof v === "string") { try { return JSON.parse(v); } catch { return v; } }
  return v;
}

function serializeP(p: any) {
  const proposedChange = safeJsonParse(p.proposedChange);
  return HarnessProposalSchema.parse({
    id: p.id,
    proposalId: p.proposalId,
    workspaceId: p.workspaceId,
    triggeredBy: p.triggeredBy,
    triggerReason: p.triggerReason,
    problemStatement: p.problemStatement,
    evidence: safeJsonParse(p.evidence) ?? [],
    proposedChange: typeof proposedChange === "object" && proposedChange !== null
      ? proposedChange
      : { targetComponent: "任务边界", description: String(proposedChange ?? ""), riskLevel: "low", automationLevel: "L1" },
    requiresHumanApproval: p.requiresHumanApproval,
    estimatedImpact: p.estimatedImpact,
    affectedAgents: safeJsonParse(p.affectedAgents) ?? [],
    rollbackPlan: p.rollbackPlan,
    status: p.status === "rolled_back" ? "rolled-back" : p.status,
    reviewedBy: p.reviewedBy ?? null,
    reviewedAt: p.reviewedAt?.toISOString() ?? null,
    previousSnapshot: p.previousSnapshot ?? null,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
    version: "1.0.0",
  });
}

export const GET = withRBAC(async (req: Request, ctx: WorkspaceContext, _routeCtx: RouteContext) => {
  try {
    const status = new URL(req.url).searchParams.get('status')
    const where = status ? ({ workspaceId: ctx.workspaceId, status } as any) : { workspaceId: ctx.workspaceId }
    const proposals = await prisma.harnessProposal.findMany({ where, orderBy: { createdAt: 'desc' } })
    return ApiResponse.ok({ proposals: proposals.map(serializeP) })
  } catch (error) { return ApiResponse.error(error instanceof Error ? error.message : '未知错误', 500) }
}, 'VIEWER')
