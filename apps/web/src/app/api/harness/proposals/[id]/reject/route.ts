/**
 * POST /api/harness/proposals/[id]/reject — 提案驳回
 *
 * Sprint 3 MVP：调用 hermes-kernel rejectHarnessProposal()
 * AuditLog 由 kernel 内部写入。
 *
 * v3.44.x P0 治理缺口复盘修复(2026-07):
 *   P0-1: 联动 decideApprovalCheckpoint —— 修复前 ApprovalCheckpoint 永远停在 pending,72h 后被 expire
 *        (与 approve/route.ts 对称,治理留痕闭环)
 */
import { prisma } from "@/lib/prisma";
import { withRBAC, type RouteContext } from "@/lib/server/api-handler";
import { actorFromSession, writeAuditLog } from "@/lib/server/audit";
import type { WorkspaceContext } from "@/lib/workspace";
import { ApiResponse } from "@/lib/server/api-response";
import { rejectHarnessProposal } from "@hermesclaw/hermes-kernel";
import {
  decideApprovalCheckpoint,
} from "@/lib/server/approval";

export const POST = withRBAC(
  async (
    _req: Request,
    ctx: WorkspaceContext,
    routeCtx: RouteContext<{ id: string }>,
  ) => {
    const { id } = await routeCtx.params;
    const actor = await actorFromSession();

    const queryWhere = id.startsWith("HEP-")
      ? { proposalId: id, workspaceId: ctx.workspaceId }
      : { id, workspaceId: ctx.workspaceId };

    const proposal = await prisma.harnessProposal.findFirst({
      where: queryWhere,
    });
    if (!proposal) return ApiResponse.error("提案不存在", 404);

    const result = await rejectHarnessProposal(
      { proposalId: proposal.id, workspaceId: ctx.workspaceId, actor },
      {
        prisma,
        writeAudit: async (input) => {
          await writeAuditLog({
            workspaceId: input.workspaceId,
            actor: input.actor,
            action: input.action,
            targetType: input.targetType,
            targetId: input.targetId,
            detail: input.detail,
            riskLevel: input.riskLevel === "critical" ? "high" : input.riskLevel ?? "low",
            triggeredBy: input.triggeredBy ?? "system",
            contextSnapshot: input.contextSnapshot,
          });
        },
      },
    );

    if (!result.ok) {
      return ApiResponse.error(result.message, 400);
    }

    // ─── P0-1 修复:联动 decideApprovalCheckpoint(rejected) ─────────────────
    // 修复前:reject/route.ts 只更新 HarnessProposal,ApprovalCheckpoint 永远停在 pending
    //        72h 后被 expireStaleCheckpoints 标记为 expired,治理留痕断裂
    // 修复后:reject 成功后,反查关联的 ApprovalCheckpoint,同步调用 decideApprovalCheckpoint
    //        使 checkpoint.decision=rejected + 写入 APPROVAL_DENIED 审计
    try {
      const linkedCheckpoint = await prisma.approvalCheckpoint.findFirst({
        where: {
          proposalId: proposal.id,
          workspaceId: ctx.workspaceId,
          decision: "pending", // 只处理 pending 状态(幂等防御)
        },
        orderBy: { requestedAt: "desc" },
      });

      if (linkedCheckpoint) {
        await decideApprovalCheckpoint(
          linkedCheckpoint.checkpointId,
          "rejected",
          actor,
          {
            // reject 路径不需要 L3 二次确认(reject 本身是安全方向)
            runL3Gate: async () => ({ ok: true as const }),
            writeAuditLog: async (input: any) => {
              await writeAuditLog(input);
            },
          },
          undefined,
          { confirmed: true },
        );
      }
    } catch (err) {
      // 联动失败不阻断 reject 主流程(提案已 reject 成功),但写降级日志
      console.error("[harness-reject-api] P0-1 联动 decideApprovalCheckpoint 失败:", err);
      await writeAuditLog({
        workspaceId: ctx.workspaceId,
        actor: "system",
        action: "approval.link_failed",
        targetType: "proposal",
        targetId: proposal.id,
        detail: `reject 后联动 decideApprovalCheckpoint 失败: ${err instanceof Error ? err.message : String(err)}`,
        riskLevel: "high",
        triggeredBy: "system",
        contextSnapshot: { proposalId: proposal.id, errorCode: "APPROVAL_LINK_FAILED" },
      }).catch(() => { /* 审计失败不掩盖原始错误 */ });
    }

    return ApiResponse.ok({
      proposalId: proposal.proposalId,
      rejectedAt: new Date().toISOString(),
    });
  },
  "ADMIN",
);
