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
  // ── 规范化 DB → 契约字段（与 harness-proposal-service.ts serializeProposal 保持一致）
  // Prisma 允许的值范围大于 Zod 契约，需在序列化层收敛，否则 parse 抛 ZodError。
  // 1) triggeredBy：DB 允许 null / "auto" / "manual" / "cron.evaluation" / "cron" 等，
  //    契约仅接受 "auto" | "manual"。非 manual 一律视为 auto（含 cron 触发也算自动）。
  const triggeredBy = p.triggeredBy === "manual" ? "manual" : "auto"
  // 2) evidence：DB 为 Json，可能存储对象数组；契约要求 string[]。
  //    将每个元素降级为字符串（对象则 JSON.stringify，保留可读信息）。
  const rawEvidence = safeJsonParse(p.evidence) ?? []
  const evidence = Array.isArray(rawEvidence)
    ? rawEvidence.map((e: any) => (typeof e === "string" ? e : JSON.stringify(e)))
    : []
  // 3) rollbackPlan：DB 为 nullable String，契约为 z.string().default("")。
  //    Zod 的 default 仅对 undefined 生效，对 null 仍会报错，故显式归一为空串。
  const rollbackPlan = p.rollbackPlan ?? ""

  return HarnessProposalSchema.parse({
    id: p.id,
    proposalId: p.proposalId,
    workspaceId: p.workspaceId,
    triggeredBy,
    triggerReason: p.triggerReason ?? "",
    problemStatement: p.problemStatement ?? "",
    evidence,
    proposedChange: fallbackifyProposedChange(p.proposedChange),
    requiresHumanApproval: p.requiresHumanApproval,
    estimatedImpact: p.estimatedImpact ?? "",
    affectedAgents: safeJsonParse(p.affectedAgents) ?? [],
    rollbackPlan,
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
