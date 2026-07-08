/**
 * POST /api/harness/proposals/[id]/rollback — 提案回滚
 */
import { withRBAC, type RouteContext } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import {
  HarnessProposalRollbackSchema,
  rollbackHarnessProposalById,
  ProposalRollbackError,
} from "@/lib/server/harness-proposal-rollback-service";
import { logger } from "@/lib/logger";

export const POST = withRBAC(
  async (req, ctx, routeCtx: RouteContext<{ id: string }>) => {
    try {
      const { id } = await routeCtx.params;
      const parsed = HarnessProposalRollbackSchema.parse(await req.json().catch(() => ({})));

      const result = await rollbackHarnessProposalById({
        id,
        workspaceId: ctx.workspaceId,
        operatorId: parsed.operatorId,
        reason: parsed.reason,
        confirmationToken: parsed.confirmationToken,
      });
      return ApiResponse.ok(result);
    } catch (error) {
      if (error instanceof ProposalRollbackError) {
        return ApiResponse.error(error.message, error.status);
      }
      logger.error("POST harness rollback: 失败", {
        error: error instanceof Error ? error.message : "未知错误",
      });
      return ApiResponse.error("回滚失败", 500);
    }
  },
  "ADMIN",
);
