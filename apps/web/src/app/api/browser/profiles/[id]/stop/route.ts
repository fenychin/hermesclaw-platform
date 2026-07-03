/**
 * Browser Session Stop API — 停止 Live Browser Session
 *
 * 三域边界：apps/web 路由薄壳。
 * - 必须校验 session 属于当前 user+workspace
 * - 仅允许停止 active / starting / running / idle 状态的会话
 * - 写 AuditLog 记录停止原因
 */

import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { writeAuditLog, actorFromSession, createAuditEntry, updateAuditEntry } from "@/lib/server/audit"

const StopSessionSchema = z.object({
  sessionId: z.string().min(1),
  stopReason: z.string().min(1).max(500),
  force: z.boolean().optional(),
})

const STOPPABLE_STATUSES = new Set(["starting", "running", "idle"])

export const POST = withRBAC<{ params: Promise<{ id: string }> }>(
  async (request: Request, ctx: WorkspaceContext, { params }) => {
    try {
      const { id } = await params
      if (!id) return errorResponse("缺少 profile ID", 400)

      const rawBody = await request.json().catch(() => null)
      if (!rawBody) return errorResponse("请求体无效", 400)
      const parsed = StopSessionSchema.safeParse(rawBody)
      if (!parsed.success) {
        return errorResponse(`参数校验失败: ${parsed.error.issues.map((i) => i.message).join("; ")}`, 400)
      }
      const input = parsed.data

      const session = await prisma.liveBrowserSession.findFirst({
        where: {
          sessionId: input.sessionId,
          workspaceId: ctx.workspaceId,
          userId: ctx.userId,
        },
      })
      if (!session) {
        return errorResponse("Live browser session 不存在或无权访问", 404)
      }
      if (session.status === "stopped" || session.status === "expired" || session.status === "failed") {
        return errorResponse(`会话已处于终止状态（${session.status}），无需重复停止`, 409)
      }
      if (!input.force && !STOPPABLE_STATUSES.has(session.status)) {
        return errorResponse(`当前状态 ${session.status} 不允许常规停止，请使用 force=true`, 409)
      }

      const actor = await actorFromSession()
      const entry = await createAuditEntry({
        actor,
        action: "browser.session.stop",
        targetType: "browser_session",
        targetId: session.sessionId,
        detail: `停止 session: ${input.stopReason}`,
        riskLevel: "medium",
        workspaceId: ctx.workspaceId,
        triggeredBy: "user",
        contextSnapshot: {
          profileId: session.profileId,
          force: Boolean(input.force),
          previousStatus: session.status,
        },
      })

      try {
        const updated = await prisma.liveBrowserSession.update({
          where: { id: session.id },
          data: {
            status: "stopped",
            stoppedAt: new Date(),
            stopReason: input.stopReason,
            lastHeartbeatAt: new Date(),
          },
        })

        await updateAuditEntry({
          auditId: entry.auditId,
          status: "success",
          detail: `session 已停止: ${updated.sessionId}`,
        })

        void writeAuditLog({
          actor,
          action: "browser.session.stopped",
          targetType: "browser_session",
          targetId: updated.sessionId,
          detail: input.stopReason,
          riskLevel: "medium",
          workspaceId: ctx.workspaceId,
          workflowRunId: updated.workflowRunId ?? undefined,
        }).catch(() => {})

        return successResponse({
          sessionId: updated.sessionId,
          status: updated.status,
          stoppedAt: updated.stoppedAt,
          stopReason: updated.stopReason,
        })
      } catch (error) {
        await updateAuditEntry({
          auditId: entry.auditId,
          status: "failed",
          detail: `停止失败: ${error instanceof Error ? error.message : "未知错误"}`,
        })
        logger.error("[browser/profiles/stop] 停止失败", {
          error: error instanceof Error ? error.message : String(error),
        })
        return errorResponse("停止 live browser session 失败", 500)
      }
    } catch (error) {
      logger.error("[browser/profiles/stop] 路由异常", {
        error: error instanceof Error ? error.message : String(error),
      })
      return errorResponse("停止 live browser session 失败", 500)
    }
  },
  "MEMBER",
)
