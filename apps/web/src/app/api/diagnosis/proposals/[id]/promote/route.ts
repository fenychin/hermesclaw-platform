import { NextRequest } from "next/server";
import { z } from "zod";
import { rateLimit, getClientIp } from "@/lib/rate-limit";
import { buildWorkspaceContext } from "@/lib/workspace";
import { requireRestrictedPageApiAccess } from "@/lib/server/restricted-page-access";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { writeAuditLog } from "@/lib/server/audit";
import { AuditAction } from "@orrix/agent-os/event-contracts";
import { CompassSubmissionSchema } from "@orrix/agent-os/event-contracts";
import { deriveAgentBlueprint } from "@/lib/compass/compass-agent-blueprint";

export const runtime = "nodejs";

/**
 * 诊断方案推送（POST /api/diagnosis/proposals/[id]/promote）
 *
 * 诊断结果从「文档」升格为「可治理的项目定制资产」：
 * 1. projectId 提供时 → upsert ProjectInstruction（方案全文追加为项目规则核心附件，
 *    版本递增），并把 CompassProposal.projectId 落定归属；
 * 2. createHarnessProposal=true → 生成 HarnessProposal（triggerReason 使用既有枚举
 *    PLAN_DELIVERY_PROPOSED = plan.delivery.proposed），随数字员工定制蓝图进入
 *    既有「审批 → 灰度 → 生效/回滚」治理通道；
 * 3. 全程 COMPASS_PROPOSAL_PROMOTED 审计留痕（workspaceId/targetType/targetId 顶层关联）。
 */

const PromoteSchema = z.object({
  projectId: z.string().min(1).max(64).optional(),
  createHarnessProposal: z.boolean().default(true),
});

function hepid(): string {
  return `HEP-${Date.now()}`;
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  // 受限页面（销售工具机制）：仅白名单销售账户与全局管理员可用
  const denied = await requireRestrictedPageApiAccess(req);
  if (denied) return denied;

  const ip = getClientIp(req);
  if (!rateLimit(ip, 20, 60_000)) {
    return Response.json({ error: "过于频繁，请稍后重试" }, { status: 429 });
  }

  let body: z.infer<typeof PromoteSchema>;
  try {
    body = PromoteSchema.parse(await req.json());
  } catch {
    return Response.json({ error: "请求体校验失败" }, { status: 400 });
  }

  const ctx = await buildWorkspaceContext(req);
  const { id } = await params;

  const proposal = await prisma.compassProposal.findFirst({
    where: { id, workspaceId: ctx.workspaceId },
  });
  if (!proposal) {
    return Response.json({ error: "方案不存在或已删除" }, { status: 404 });
  }

  const parsedSubmission = CompassSubmissionSchema.safeParse(
    JSON.parse(proposal.submissionJson),
  );
  const submission = parsedSubmission.success ? parsedSubmission.data : null;
  const blueprint = submission ? deriveAgentBlueprint(submission) : null;

  const promoted: {
    projectId?: string;
    instructionVersion?: string;
    harnessProposalId?: string;
  } = {};

  try {
    // ── 1. 项目规则附件：upsert ProjectInstruction ──
    if (body.projectId) {
      const project = await prisma.project.findFirst({
        where: { id: body.projectId, workspaceId: ctx.workspaceId },
        select: { id: true },
      });
      if (!project) {
        return Response.json({ error: "项目不存在或不属于当前工作区" }, { status: 404 });
      }
      const existing = await prisma.projectInstruction.findUnique({
        where: { projectId: body.projectId },
      });
      const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
      const attachment = `\n\n---\n\n<!-- compass-proposal:${proposal.id} | ${stamp} -->\n# 【诊断罗盘附件】${proposal.title}\n\n${proposal.planMarkdown}`;
      const instruction = await prisma.projectInstruction.upsert({
        where: { projectId: body.projectId },
        update: {
          content: `${existing?.content ?? ""}${attachment}`,
          version: nextVersion(existing?.version),
        },
        create: {
          projectId: body.projectId,
          workspaceId: ctx.workspaceId,
          content: `# 项目规则 · 诊断罗盘定制附件\n${attachment}`,
          version: "1.0.0",
        },
        select: { version: true },
      });
      await prisma.compassProposal.update({
        where: { id: proposal.id },
        data: { projectId: body.projectId },
      });
      // P1-6（2026-10-29 审查修复）：诊断罗盘行业血缘落到 Project —— 此前
      // proposal.country/industryId 在 promote 时丢失，项目行业只能靠手工重填
      await prisma.project.update({
        where: { id: body.projectId },
        data: {
          country: proposal.country,
          industryId: proposal.industryId || null,
        },
      });
      promoted.projectId = body.projectId;
      promoted.instructionVersion = instruction.version;
    }

    // ── 2. Harness 交付提案：进入审批-灰度通道 ──
    if (body.createHarnessProposal && blueprint) {
      const summary = blueprint.agents
        .map((a) => `${a.name}（${a.activeCount}确认/${a.recommendedCount}推荐）`)
        .join("、");
      const created = await prisma.harnessProposal.create({
        data: {
          proposalId: hepid(),
          title: `${proposal.clientName} · 数字员工交付提案（诊断罗盘）`,
          severity: "medium",
          proposalType: "skill_binding",
          signalSnapshot: JSON.stringify({
            source: "diagnostic_compass",
            compassProposalId: proposal.id,
            country: proposal.country,
            packageMode: proposal.packageMode,
            industryId: proposal.industryId,
            engine: proposal.engine,
          }),
          workspaceId: ctx.workspaceId,
          triggeredBy: "manual",
          triggerReason: "plan.delivery.proposed",
          problemStatement: `${proposal.clientName}（${proposal.industryName || "行业待定"}）现场诊断完成，需要按定制蓝图部署数字员工团队`,
          evidence: blueprint.agents.flatMap((agent) =>
            agent.skills
              .filter((s) => s.status !== "pending")
              .map((s) => ({
                agent: agent.name,
                skill: s.label,
                status: s.status,
                evidence: s.evidence?.answerLabels ?? [],
                reason: s.recommendationReason,
              })),
          ),
          proposedChange: {
            targetComponent: "digital_worker_blueprint",
            description: summary,
            riskLevel: "medium",
            automationLevel: "L2",
          },
          requiresHumanApproval: true,
          estimatedImpact: proposal.title,
          affectedAgents: blueprint.agents.map((a) => a.name),
          rollbackPlan: "审批驳回或灰度异常时，蓝图不生效；已挂接的项目附件保留原文可追溯",
        },
        select: { id: true, proposalId: true },
      });
      promoted.harnessProposalId = created.proposalId;
    }

    // ── 3. 审计留痕（顶层字段强关联）──
    await writeAuditLog({
      actor: ctx.userId ?? "compass-workbench",
      action: AuditAction.COMPASS_PROPOSAL_PROMOTED,
      targetType: "compassProposal",
      targetId: proposal.id,
      workspaceId: ctx.workspaceId,
      riskLevel: "medium",
      detail: `诊断方案推送：${promoted.projectId ? `项目附件(${promoted.instructionVersion}) ` : ""}${promoted.harnessProposalId ? `Harness提案(${promoted.harnessProposalId})` : ""}`.trim(),
      contextSnapshot: {
        country: proposal.country,
        packageMode: proposal.packageMode,
        engine: proposal.engine,
        projectId: promoted.projectId,
        harnessProposalId: promoted.harnessProposalId,
      },
    });

    return Response.json({ promoted });
  } catch (err) {
    logger.error("[compass/promote] 推送失败", {
      error: err instanceof Error ? err.message : String(err),
    });
    return Response.json({ error: "推送失败，请稍后重试" }, { status: 500 });
  }
}

/** 语义化版本递增（1.2.3 → 1.2.4；解析失败回到 1.0.0） */
function nextVersion(version: string | undefined): string {
  if (!version) return "1.0.0";
  const parts = version.split(".").map((n) => Number.parseInt(n, 10));
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return "1.0.0";
  parts[2] += 1;
  return parts.join(".");
}
