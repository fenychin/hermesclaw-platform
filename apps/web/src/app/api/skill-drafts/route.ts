/**
 * GET /api/skill-drafts —— 列表查询（§L.9 P0.3）
 *
 * 治理对齐（AGENTS.md）：
 * - §2.1 Hermes 拥有 SkillBinding 策略权 — UI 端只读展示 + 批准/驳回
 * - §6.4 workspaceId 归属校验（withRBAC 自动处理）
 * - §4.2 默认禁止高危自动修改 — approve/reject 必须经人工审批
 *
 * 范围：纯查询，**不**写库。approve/reject 走 `/api/skill-drafts/[id]/approve|reject`。
 *
 * @module apps/web
 */

import { withRBAC } from "@/lib/server/api-handler"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"

export const dynamic = "force-dynamic"

export const GET = withRBAC(
  async (_request, ctx) => {
    try {
      const { searchParams } = new URL(_request.url)
      const statusFilter = searchParams.get("status") // pending_review | approved | rejected | null=all
      const limit = Math.min(Number(searchParams.get("limit") ?? "50"), 100)

      // §6.4：强制 workspaceId 过滤
      const where: any = { workspaceId: ctx.workspaceId }
      if (statusFilter && ["pending_review", "approved", "rejected"].includes(statusFilter)) {
        where.status = statusFilter
      }

      const drafts = await prisma.learnedSkillDraft.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: limit,
        select: {
          skillDraftId: true,
          sourceSkillId: true,
          sourceWorkflowRunId: true,
          proposedBy: true,
          trigger: true,
          rationale: true,
          status: true,
          approvalCheckpointId: true,
          createdAt: true,
          updatedAt: true,
        },
      })

      const groupStats = await prisma.learnedSkillDraft.groupBy({
        by: ["status"],
        where: { workspaceId: ctx.workspaceId },
        _count: { id: true },
      })
      const stats = {
        pending_review: 0,
        approved: 0,
        rejected: 0,
      } as Record<string, number>
      for (const g of groupStats) {
        stats[g.status] = g._count.id
      }

      return Response.json({
        success: true,
        data: {
          drafts: drafts.map((d) => ({
            ...d,
            createdAt: d.createdAt.toISOString(),
            updatedAt: d.updatedAt.toISOString(),
          })),
          stats,
          total: drafts.length,
          contractVersion: "0.1.0",
        },
      })
    } catch (err: any) {
      logger.error("[GET /api/skill-drafts] 异常", {
        error: err?.message ?? String(err),
      })
      return Response.json(
        { success: false, error: err?.message ?? "Internal error" },
        { status: 500 },
      )
    }
  },
  "MEMBER",
)
