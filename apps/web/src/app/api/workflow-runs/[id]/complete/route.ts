/**
 * [OpenClaw → Hermes 回调] POST /api/workflow-runs/:id/complete
 * 域：Hermes Control Kernel（接收 OpenClaw 回传）
 * 回滚路径：任意子步骤失败均写降级日志，不阻断主状态更新
 */
import { withRBAC, type RouteContext } from "@/lib/server/api-handler";
import {
  completeWorkflowRun,
  WorkflowRunNotFoundError,
  WorkflowRunForbiddenError,
  WorkflowRunAlreadyCompletedError,
} from "@/lib/server/workflow-run-completion-service";
import { evaluateDelivery } from "@/lib/server/delivery-evaluation-service";

export const POST = withRBAC(
  async (request: Request, ctx, routeContext: RouteContext<{ id: string }>) => {
    const { id } = await routeContext.params;
    const body = await request.json().catch(() => ({}));

    try {
      const result = await completeWorkflowRun({
        id,
        workspaceId: ctx.workspaceId,
        summaryText: body.summaryText || body.summary,
        outputData: body.outputData,
        taskId: body.taskId,
        agentId: body.agentId,
      });

      // Phase 4 修复闭环：workflow 完成后触发交付裁定，生成 DeliveryRecord + DeliverySummary
      // 不阻断 complete 主流程；评估失败仅记录，由 status API 兜底显示
      if (result?.success && result.data?.workflowRunId) {
        try {
          await evaluateDelivery(result.data.workflowRunId, ctx.workspaceId);
        } catch {
          // 评估失败不阻断 complete；DeliveryRecord 缺失时 status API 返回 null，卡片显示"未评估"
        }
      }

      return Response.json(result);
    } catch (error) {
      if (error instanceof WorkflowRunNotFoundError) {
        return Response.json({ success: false, error: error.message }, { status: 404 });
      }
      if (error instanceof WorkflowRunForbiddenError) {
        return Response.json({ success: false, error: error.message }, { status: 403 });
      }
      if (error instanceof WorkflowRunAlreadyCompletedError) {
        return Response.json({ success: false, error: error.message }, { status: 409 });
      }
      throw error;
    }
  },
  "MEMBER"
);
