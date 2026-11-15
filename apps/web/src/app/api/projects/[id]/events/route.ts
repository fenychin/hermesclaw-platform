/**
 * GET /api/projects/[id]/events — 项目级执行事件流查询（只读）
 *
 * 三域归属：OpenClaw Execution Runtime（执行轨迹查询）
 *
 * 按 project.id 查询关联的 workflowRuns → 聚合 StepRun 记录，
 * 映射为类 ExecutionEvent 结构（eventType / status / timestamp / payload）。
 *
 * 数据源说明：
 * - ExecutionEvent 无独立 DB 表，StepRun 是当前唯一可信的事件载体
 * - 每个 StepRun 对应一个 workflow 节点执行步骤
 * - nodeType 映射为 eventType 族（run.* / tool.* / session.*）
 *
 * 安全约束：
 * - RBAC 最低角色 VIEWER
 * - workspace 边界校验
 */
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import { logger } from "@/lib/logger";
import { getProjectWorkflowRunIds } from "@/lib/server/project-service";
import { assertProjectAccess } from "@/lib/server/project-access";
import { prisma } from "@/lib/prisma";
import type { WorkspaceContext } from "@/lib/workspace";

/** nodeType → eventType 映射（对齐 AGENTS.md §3.2 事件族） */
const NODE_TYPE_TO_EVENT: Record<string, string> = {
  "agent-call": "run.agent.called",
  "skill-call": "run.skill.called",
  "connector-call": "tool.call.executed",
  condition: "run.condition.evaluated",
  "human-approval": "session.approval.requested",
  merge: "run.merge.executed",
  branch: "run.branch.executed",
  delay: "run.delay.triggered",
};

/** StepRun 执行状态 → ExecutionEvent status */
function mapStatus(s: string): string {
  switch (s) {
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "running":
      return "running";
    case "waiting":
      return "waiting";
    case "skipped":
      return "skipped";
    default:
      return "pending";
  }
}

export const GET = withRBAC(
  async (
    req: Request,
    ctx: WorkspaceContext,
    routeContext: { params: Promise<{ id: string }> },
  ) => {
    const { id: projectId } = await routeContext.params;
    if (!projectId) return ApiResponse.apiError("缺少项目 ID", 400);

    const url = new URL(req.url);
    const limit = Math.min(
      Math.max(parseInt(url.searchParams.get("limit") || "50", 10) || 50, 1),
      200,
    );

    try {
      // 0. 项目成员门禁（2026-10-15 项目多用户协作）：非成员 404 防枚举
      const access = await assertProjectAccess(ctx, projectId, "VIEWER");
      if (access instanceof Response) return access;
      // 1. 校验 project 归属 + 取 workflowRunIds
      const projectRuns = await getProjectWorkflowRunIds(
        ctx.workspaceId,
        projectId,
      );
      if (!projectRuns.ok) {
        const status =
          projectRuns.reason === "not_found" ? 404 : 403;
        const message =
          projectRuns.reason === "not_found"
            ? "项目不存在"
            : "无权访问该项目";
        return ApiResponse.apiError(message, status);
      }

      if (projectRuns.workflowRunIds.length === 0) {
        logger.info(
          "[GET /api/projects/[id]/events] project 无关联 workflowRun",
          { projectId, workspaceId: ctx.workspaceId },
        );
        return ApiResponse.ok({
          events: [],
          workflowRunCount: 0,
          hasStandardEvents: false,
        });
      }

      // 2. 按 runIds 聚合查询 StepRun（上限 50 个 run）
      const stepRuns = await prisma.stepRun.findMany({
        where: {
          workspaceId: ctx.workspaceId,
          runId: { in: projectRuns.workflowRunIds },
        },
        orderBy: { createdAt: "desc" },
        take: limit,
        select: {
          id: true,
          stepId: true,
          runId: true,
          nodeId: true,
          nodeType: true,
          status: true,
          inputData: true,
          outputData: true,
          errorCode: true,
          errorMessage: true,
          startedAt: true,
          completedAt: true,
          durationMs: true,
          createdAt: true,
        },
      });

      // 3. 映射为类 ExecutionEvent 结构
      const events = stepRuns.map((s) => ({
        eventId: s.stepId,
        taskId: s.runId,
        workflowRunId: s.runId,
        runtimeId: "openclaw-runtime",
        eventType:
          NODE_TYPE_TO_EVENT[s.nodeType] ?? `run.${s.nodeType}.executed`,
        status: mapStatus(s.status),
        timestamp: (s.startedAt ?? s.createdAt).toISOString(),
        payload: {
          nodeId: s.nodeId,
          nodeType: s.nodeType,
          inputData: s.inputData ?? {},
          outputData: s.outputData ?? {},
          errorCode: s.errorCode,
          errorMessage: s.errorMessage,
          durationMs: s.durationMs,
          completedAt: s.completedAt?.toISOString() ?? null,
        },
        version: "1.0.0",
      }));

      logger.info(
        "[GET /api/projects/[id]/events] 事件流查询成功",
        {
          projectId,
          workspaceId: ctx.workspaceId,
          runCount: projectRuns.workflowRunIds.length,
          eventCount: events.length,
        },
      );

      return ApiResponse.ok({
        events,
        workflowRunCount: projectRuns.workflowRunIds.length,
        hasStandardEvents: events.length > 0,
      });
    } catch (error) {
      logger.error("[GET /api/projects/[id]/events] 事件流查询失败", {
        projectId,
        workspaceId: ctx.workspaceId,
        error: error instanceof Error ? error.message : "未知错误",
      });
      return ApiResponse.apiError(
        error instanceof Error ? error.message : "获取事件流失败",
        500,
      );
    }
  },
  "VIEWER",
);