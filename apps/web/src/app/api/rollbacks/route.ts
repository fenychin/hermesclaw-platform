import { withRBAC } from "@/lib/server/api-handler";
import { checkConfirmValue } from "@/lib/server/guardrail";
import { formatRollbackError, listRollbacks, RollbackStatus } from "@/lib/server/manual-rollback-service";
import { RollbackValidationError, triggerManualRollback } from "@/lib/server/manual-rollback-service";

export const GET = withRBAC(async (request, ctx) => {
  try {
    const { searchParams } = new URL(request.url);
    const result = await listRollbacks(ctx.workspaceId, {
      agentId: searchParams.get("agentId") || undefined,
      status: (searchParams.get("status") as RollbackStatus) || undefined,
    });
    return Response.json({ success: true, data: result });
  } catch (error) { return formatRollbackError(error); }
}, "VIEWER");

export const POST = withRBAC(async (request, ctx) => {
  try {
    let body: Record<string, unknown> = {};
    try { body = await request.json(); } catch { return Response.json({ success: false, error: "请求体必须为 JSON" }, { status: 400 }); }
    const confirmResult = await checkConfirmValue(body.confirm, "手动触发回滚属于高危变更，需要二次确认");
    if (!confirmResult.ok) return confirmResult.response;
    // B10 修复：同时支持 canaryId 与 snapshotId（二选一）
    const canaryId = body.canaryId as string | undefined;
    const snapshotId = body.snapshotId as string | undefined;
    if (!canaryId && !snapshotId) {
      return Response.json(
        { success: false, error: "必须提供 canaryId 或 snapshotId 之一" },
        { status: 400 },
      );
    }
    const result = await triggerManualRollback({
      canaryId,
      snapshotId,
      workspaceId: ctx.workspaceId,
      reason: body.reason as string,
      triggeredBy: (confirmResult.actor || body.triggeredBy || "system") as string,
    });
    return Response.json(result);
  } catch (error) {
    if (error instanceof RollbackValidationError) return Response.json({ success: false, error: error.message }, { status: 400 });
    return formatRollbackError(error);
  }
}, "ADMIN");
