/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * GET /api/sessions/list
 *
 * 返回当前工作空间内的 OrchestrationSession 列表，用于 /workspace/sessions 页面。
 */
import { prisma } from "@/lib/prisma";
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";

export const GET = withRBAC(async (_req: Request, ctx: any) => {
  try {
    const workspaceId = ctx.workspaceId || "default";

    const sessions = await prisma.orchestrationSession.findMany({
      where: { workspaceId },
      orderBy: { createdAt: "desc" },
      take: 100,
      select: {
        sessionId: true,
        workflowRunId: true,
        orchestratorAgentId: true,
        status: true,
        mode: true,
        goal: true,
        startedAt: true,
        completedAt: true,
        failedAt: true,
        failureReason: true,
        humanInterventionReason: true,
        createdBy: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    const formatted = sessions.map((s) => ({
      sessionId: s.sessionId,
      workflowRunId: s.workflowRunId,
      orchestratorAgentId: s.orchestratorAgentId,
      status: s.status,
      mode: s.mode,
      goal: s.goal,
      startedAt: s.startedAt?.toISOString() ?? null,
      completedAt: s.completedAt?.toISOString() ?? null,
      failedAt: s.failedAt?.toISOString() ?? null,
      failureReason: s.failureReason,
      humanInterventionReason: s.humanInterventionReason,
      createdBy: s.createdBy,
      createdAt: s.createdAt.toISOString(),
      updatedAt: s.updatedAt.toISOString(),
    }));

    return ApiResponse.ok({ sessions: formatted });
  } catch (error) {
    return ApiResponse.apiError(
      error instanceof Error ? error.message : "获取会话列表失败",
      500,
    );
  }
}, "VIEWER");
