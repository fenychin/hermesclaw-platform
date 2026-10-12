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
import type { Prisma } from "@/generated/prisma-v3/client"

export const dynamic = "force-dynamic"

export const GET = withRBAC(
  async (_request, ctx) => {
    try {
      const { searchParams } = new URL(_request.url)
      const statusFilter = searchParams.get("status") // pending_review | approved | rejected | null=all
      const limit = Math.min(Number(searchParams.get("limit") ?? "50"), 100)

      // §6.4：强制 workspaceId 过滤
      const where: Prisma.LearnedSkillDraftWhereInput = { workspaceId: ctx.workspaceId }
      if (statusFilter === "pending_review" || statusFilter === "approved" || statusFilter === "rejected") {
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
          // 修复：补全审批闭环数据 —— approve/reject 路由写入这三个字段，
          // GET 必须返回，否则前端无法展示"谁审批/何时审批/驳回原因"
          reviewedBy: true,
          reviewedAt: true,
          rejectedReason: true,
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
      // 修复：total 应为该 workspace 下所有状态 draft 的总数（stats 三项之和），
      // 而非当前 status 筛选下的 drafts.length —— 否则切 tab 时"总数"会跟着变小
      const total = stats.pending_review + stats.approved + stats.rejected

      return Response.json({
        success: true,
        data: {
          drafts: drafts.map((d) => ({
            ...d,
            createdAt: d.createdAt.toISOString(),
            updatedAt: d.updatedAt.toISOString(),
            // reviewedAt 可能为 null（pending_review 状态），需条件序列化
            reviewedAt: d.reviewedAt ? d.reviewedAt.toISOString() : null,
          })),
          stats,
          total,
          contractVersion: "0.1.0",
        },
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      logger.error("[GET /api/skill-drafts] 异常", {
        error: message,
      })
      return Response.json(
        { success: false, error: message },
        { status: 500 },
      )
    }
  },
  "MEMBER",
)
