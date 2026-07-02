/**
 * [Hermes 层] POST /api/workflow-runs/:id/resume
 * 供审批通过后唤醒 WorkflowRun，也可供前端手动重试。
 * 域：Hermes Control Kernel
 * 审计点：approval.verified 写入 AuditLog + ExecutionEvent
 * 人工审批点：上游已通过 ApprovalCheckpoint，此处不再重复校验
 * 回滚路径：状态未变更时幂等返回，不抛出异常
 */
import { withRBAC } from "@/lib/server/api-handler";
import { resumeWorkflowRun } from "@/lib/server/workflow-run-starter";
import type { RouteContext } from "@/lib/server/api-handler";

export const POST = withRBAC(
  async (request: any, ctx: any, routeContext: RouteContext<{ id: string }>) => {
    const { id } = await routeContext.params;
    const body = await request.json().catch(() => ({}));
    const approvedBy = body.approvedBy || ctx.userId || "system";
    const checkpointId = body.checkpointId || "";
    const taskId = body.taskId || null;
    const agentId = body.agentId || null;

    const result = await resumeWorkflowRun(id, {
      approvedBy,
      checkpointId,
      workspaceId: ctx.workspaceId,
      taskId,
      agentId,
    });

    return Response.json({ success: true, data: result });
  },
  "MEMBER"
);
