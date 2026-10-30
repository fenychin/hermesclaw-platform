import { buildWorkspaceContext } from "@/lib/workspace";
import { requireRestrictedPageApiAccess } from "@/lib/server/restricted-page-access";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

/**
 * 诊断罗盘 · 自我升级洞察（GET /api/diagnosis/insights）
 *
 * 从本工作区历史方案（compass_proposals.submissionJson 快照）聚合高频答案场景：
 * questionId → 被明确选择（激活技能的答案）的次数。消费方：
 * 1. 蓝图推荐态（deriveAgentBlueprint 的 insights 入参 → recommended 徽标）
 * 2. LLM 载荷（agentBlueprint 随 prompt 注入 → 方案自我校准）
 * 统计只读、纯聚合，不含任何客户正文。
 */

export async function GET(request: Request) {
  // 受限页面（销售工具机制）：仅白名单销售账户与全局管理员可用
  const denied = await requireRestrictedPageApiAccess(request);
  if (denied) return denied;

  try {
    const ctx = await buildWorkspaceContext(request);
    const rows = await prisma.compassProposal.findMany({
      where: { workspaceId: ctx.workspaceId },
      orderBy: { createdAt: "desc" },
      take: 200,
      select: { submissionJson: true },
    });

    const counts: Record<string, number> = {};
    let parsed = 0;
    for (const row of rows) {
      try {
        const submission = JSON.parse(row.submissionJson) as {
          marketingAgent?: Record<string, unknown>;
          salesAgent?: Record<string, unknown>;
          csAgent?: Record<string, unknown>;
          opsAgent?: Record<string, unknown>;
          hrAgent?: Record<string, unknown>;
          financeAgent?: Record<string, unknown>;
          xGovernance?: Record<string, unknown>;
        };
        parsed += 1;
        for (const group of [
          submission.marketingAgent,
          submission.salesAgent,
          submission.csAgent,
          submission.opsAgent,
          submission.hrAgent,
          submission.financeAgent,
          submission.xGovernance,
        ]) {
          for (const [qid, value] of Object.entries(group ?? {})) {
            const picked = Array.isArray(value) ? value : [value];
            if (picked.length > 0) counts[qid] = (counts[qid] ?? 0) + 1;
          }
        }
      } catch {
        /* 跳过损坏快照 */
      }
    }

    return Response.json({
      proposalCount: rows.length,
      parsedCount: parsed,
      insights: counts,
    });
  } catch (err) {
    logger.warn("[compass/insights] 洞察聚合失败", {
      error: err instanceof Error ? err.message : String(err),
    });
    return Response.json({ error: "洞察聚合失败" }, { status: 500 });
  }
}
