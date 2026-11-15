import { buildWorkspaceContext } from "@/lib/workspace";
import { successResponse, errorResponse } from "@/lib/api-utils";
import { getBackgroundChatRun, stopBackgroundChatRun } from "@/lib/server/background-chat-store";

/**
 * POST /api/chat/stop  body: { runId }
 *
 * 2026-11-03 后台任务持久化：显式停止后台对话运行。
 * 生成与响应解耦后，前端「停止」按钮的 fetch abort 不再中止上游生成，
 * 必须通过本端点显式停止（中止上游 LLM/工具循环，停止计费）。
 */
export async function POST(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request);
    const body = (await request.json().catch(() => null)) as { runId?: string } | null;
    const runId = body?.runId;
    if (!runId) return errorResponse("缺少 runId 参数", 400);

    const run = getBackgroundChatRun(runId);
    if (!run) return errorResponse("后台运行不存在或已过期", 404);
    if (run.workspaceId !== ctx.workspaceId) return errorResponse("无权停止该后台运行", 403);

    stopBackgroundChatRun(runId);
    return successResponse({ ok: true, status: "stopped" });
  } catch (error) {
    return errorResponse(
      error instanceof Error ? error.message : "停止后台运行失败",
      500,
    );
  }
}
