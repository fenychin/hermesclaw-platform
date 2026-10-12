import { NextResponse } from "next/server";
import { buildWorkspaceContext } from "@/lib/workspace";
import { startAgentWorkflowRun } from "@/lib/server/workflow-run-starter";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ sessionId: string }> }
) {
  try {
    const { sessionId } = await params;
    const ctx = await buildWorkspaceContext(request);
    let body: { input?: unknown; agentId?: string } = {};
    try {
      body = await request.json();
    } catch {}

    const { input, agentId } = body;
    // H-1 修复：workspaceId 必须来自认证上下文，不接受 body 越权传入
    // 原代码 `const { input, agentId, workspaceId } = body; ... !workspaceId` 允许
    // 用户在 body 中伪造 workspaceId 访问其他租户资源
    if (!input || !agentId) {
      return NextResponse.json({ success: false, error: "Missing required fields (input, agentId)" }, { status: 400 });
    }
    if (!ctx.workspaceId) {
      return NextResponse.json({ success: false, error: "Unauthorized: no workspace context" }, { status: 401 });
    }

    const result = await startAgentWorkflowRun({
      agentId,
      input,
      workspaceId: ctx.workspaceId, // 强制使用认证上下文
      userId: ctx.userId,
    });

    const { taskId, ...rest } = result;

    return NextResponse.json({
      success: true,
      taskId,
      ...rest
    });
  } catch (error: unknown) {
    return NextResponse.json({ success: false, error: error instanceof Error ? error.message : "Internal Server Error" }, { status: 500 });
  }
}
