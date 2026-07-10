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
