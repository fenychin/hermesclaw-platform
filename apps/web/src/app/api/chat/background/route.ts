import { buildWorkspaceContext } from "@/lib/workspace";
import { successResponse, errorResponse } from "@/lib/api-utils";
import { backgroundRunView, getBackgroundChatRun } from "@/lib/server/background-chat-store";

/**
 * GET /api/chat/background?runId=xxx
 *
 * 2026-11-03 后台任务持久化：查询后台对话运行进度。
 * 客户端切路由后返回话题页时，凭 sendMessage 捕获的 X-Bg-Run-Id 轮询本端点，
 * 实时展示部分内容；结束后凭 conversationId 从数据库加载完整对话。
 */
export async function GET(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request);
    const runId = new URL(request.url).searchParams.get("runId");
    if (!runId) return errorResponse("缺少 runId 参数", 400);

    const run = getBackgroundChatRun(runId);
    if (!run) return errorResponse("后台运行不存在或已过期", 404);
    // 租户隔离：仅本工作空间可见
    if (run.workspaceId !== ctx.workspaceId) return errorResponse("无权访问该后台运行", 403);

    return successResponse({ run: backgroundRunView(run) });
  } catch (error) {
    return errorResponse(
      error instanceof Error ? error.message : "查询后台运行失败",
      500,
    );
  }
}
