/**
 * GET /api/mvp/summary?taskId=xxx
 *
 * MVP：拉取任务的 ExecutionSummary + ActionReceipt（最终汇总裁定 + 回执）。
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
    summary: rec.summary,
    receipt: rec.receipt,
  });
}
