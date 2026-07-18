/**
 * GET /api/mvp/events?taskId=xxx
 *
 * MVP：拉取任务的 ExecutionEvent 流（投影用，不用于下游调度）。
 *
 * 行为：
 *   - 命中：返回 events[] + 任务 status + failureReason
 *   - 未命中：返回 404
 */
import { NextRequest } from "next/server";
import { getTask } from "@/lib/server/mvp-store";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const taskId = req.nextUrl.searchParams.get("taskId");
  if (!taskId) {
    return Response.json(
      { ok: false, error: { message: "缺少 taskId" } },
      { status: 400 },
    );
  }

  const rec = getTask(taskId);
  if (!rec) {
    return Response.json(
      { ok: false, error: { message: `未找到 taskId=${taskId}` } },
      { status: 404 },
    );
  }

  return Response.json({
    ok: true,
    taskId: rec.taskId,
    workflowRunId: rec.workflowRunId,
    traceId: rec.traceId,
    status: rec.status,
    failureReason: rec.failureReason,
    events: rec.events,
  });
}
