/**
 * POST /api/schedules/[id]/executions/[executionId]/heartbeat
 *
 * v3.00.18.04-beta — 定时任务执行心跳续期 API
 *
 * 用途:长时运行任务(如深度研究 300s)定期更新 lastHeartbeatAt,
 *      避免被 cron tick 的僵尸检测误判为已死执行。
 *
 * 调用时机:
 *   - 任务开始时(由 user-cron-runner.ts 自动设置)
 *   - 长时任务每 60s 调用一次(Python research-service 内部可调)
 *   - 任务完成时(由 user-cron-runner.ts 自动更新)
 *
 * 安全约束:
 *   - RBAC MEMBER 以上 + workspaceId 归属校验
 *   - 只能更新自己 workspace 的 execution
 *   - 终态(success/failed/skipped)不接受心跳,返回 410 Gone
 *
 * 审计动作:
 *   - schedule.execution.heartbeat (riskLevel: low, fire-and-forget)
 *
 * @module apps/web
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { withRBAC } from "@/lib/server/api-handler";
import { writeAuditLog } from "@/lib/server/audit";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const POST = withRBAC<{ params: Promise<{ id: string; executionId: string }> }>(
  async (request: Request, ctx, routeContext: { params: Promise<{ id: string; executionId: string }> }) => {
    const { id: scheduleId, executionId } = await routeContext.params;

    try {
      // 查询执行记录,校验 workspace 归属
      const execution = await prisma.scheduleExecution.findFirst({
        where: {
          id: executionId,
          scheduleId,
          workspaceId: ctx.workspaceId,
        },
        select: { id: true, status: true, triggeredAt: true, lastHeartbeatAt: true },
      });

      if (!execution) {
        return NextResponse.json(
          { success: false, error: { code: "NOT_FOUND", message: "执行记录不存在" } },
          { status: 404 },
        );
      }

      // 终态校验:已完成的执行不接受心跳
      if (execution.status === "success" || execution.status === "failed" || execution.status === "skipped") {
        return NextResponse.json(
          {
            success: false,
            error: {
              code: "EXECUTION_TERMINATED",
              message: `执行已处于终态(${execution.status}),不接受心跳`,
            },
          },
          { status: 410 },
        );
      }

      // 更新心跳时间
      const now = new Date();
      await prisma.scheduleExecution.update({
        where: { id: execution.id },
        data: { lastHeartbeatAt: now },
      });

      // 审计日志(fire-and-forget,不阻塞响应)
      void writeAuditLog({
        actor: ctx.userId ?? "system",
        action: "schedule.execution.heartbeat",
        targetType: "userSchedule",
        targetId: scheduleId,
        detail: `execution ${executionId} 心跳续期`,
        riskLevel: "low",
        workspaceId: ctx.workspaceId,
        contextSnapshot: {
          executionId,
          previousHeartbeatAt: execution.lastHeartbeatAt?.toISOString(),
          newHeartbeatAt: now.toISOString(),
        },
      }).catch(() => {
        // 审计写入失败不影响心跳主流程
      });

      return NextResponse.json({
        success: true,
        data: {
          executionId,
          heartbeatAt: now.toISOString(),
          status: execution.status,
        },
      });
    } catch (err: unknown) {
      logger.error("[heartbeat] 心跳续期失败", {
        scheduleId,
        executionId,
        error: err instanceof Error ? err.message : "未知错误",
      });
      return NextResponse.json(
        {
          success: false,
          error: { code: "HEARTBEAT_FAILED", message: err instanceof Error ? err.message : "Internal error" },
        },
        { status: 500 },
      );
    }
  },
  "MEMBER",
);
