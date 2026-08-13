import { ApiResponse } from '@/lib/server/api-response'; import { prisma } from '@/lib/prisma'
import { withRBAC, type RouteContext } from '@/lib/server/api-handler'
import type { WorkspaceContext } from '@/lib/workspace'
import { HarnessProposalSchema } from '@hermesclaw/event-contracts'

const VALID_TARGET_COMPONENTS = new Set(["任务边界", "上下文供给", "工具接入", "反馈闭环", "安全护栏", "进化调度器"]);
const VALID_RISK_LEVELS = new Set(["low", "medium", "high", "critical"]);
const VALID_AUTOMATION_LEVELS = new Set(["L1", "L2", "L3", "L4"]);

function fallbackifyProposedChange(raw: unknown): object {
  if (raw === null || raw === undefined) {
    return { targetComponent: "工具接入", description: "", riskLevel: "low", automationLevel: "L1" };
  }
  if (typeof raw === "string") {
    try { raw = JSON.parse(raw); } catch { return { targetComponent: "工具接入", description: raw, riskLevel: "low", automationLevel: "L1" }; }
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { targetComponent: "工具接入", description: String(raw), riskLevel: "low", automationLevel: "L1" };
  }
  const obj = raw as Record<string, unknown>;
  return {
    targetComponent: typeof obj.targetComponent === "string" && VALID_TARGET_COMPONENTS.has(obj.targetComponent) ? obj.targetComponent : "工具接入",
    description: typeof obj.description === "string" ? obj.description : "",
    riskLevel: typeof obj.riskLevel === "string" && VALID_RISK_LEVELS.has(obj.riskLevel) ? obj.riskLevel : "low",
    automationLevel: typeof obj.automationLevel === "string" && VALID_AUTOMATION_LEVELS.has(obj.automationLevel) ? obj.automationLevel : "L1",
  };
}

function safeJsonParse(v: unknown) {
  if (v == null) return v;
  if (typeof v === "string") { try { return JSON.parse(v); } catch { return v; } }
  return v;
}

function serializeP(p: any) {
  return HarnessProposalSchema.parse({
    id: p.id,
    proposalId: p.proposalId,
    workspaceId: p.workspaceId,
    triggeredBy: p.triggeredBy,
    triggerReason: p.triggerReason,
    problemStatement: p.problemStatement,
    evidence: safeJsonParse(p.evidence) ?? [],
    proposedChange: fallbackifyProposedChange(p.proposedChange),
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
