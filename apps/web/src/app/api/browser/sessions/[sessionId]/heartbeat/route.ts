/**
 * POST /api/browser/sessions/[sessionId]/heartbeat
 *
 * Phase 5：LiveBrowserSession 心跳续期 API
 *
 * 三域边界：apps/web 路由薄壳。
 * - 前端每 30s 调用一次，更新 LiveBrowserSession.lastHeartbeatAt
 * - 若 expiresAt < now + 60s，自动续期到 now + ttl（默认 30 分钟）
 * - 写 AuditLog（action: "browser.session.heartbeat"）
 * - 不调用 engine（避免误触发重连）
 *
 * 不与 stop 路由冲突：路径用 [sessionId]，stop 路径用 [id]/stop
 */

import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"

const HeartbeatSchema = z.object({
  /** 续期 TTL 毫秒（默认 30 分钟；范围 60s ~ 4h） */
  extendTtlMs: z
    .number()
    .int()
    .min(60_000)
    .max(4 * 60 * 60 * 1000)
    .optional(),
})

const DEFAULT_TTL_MS = 30 * 60 * 1000
/** 距过期 < 60s 时自动续期 */
const RENEW_THRESHOLD_MS = 60_000

export const POST = withRBAC<{ params: Promise<{ sessionId: string }> }>(
  async (request: Request, ctx: WorkspaceContext, { params }) => {
    try {
      const { sessionId } = await params
      if (!sessionId) return errorResponse("缺少 sessionId", 400)

      const rawBody = await request.json().catch(() => ({}))
      const parsed = HeartbeatSchema.safeParse(rawBody)
      const extendTtlMs = parsed.success ? parsed.data.extendTtlMs ?? DEFAULT_TTL_MS : DEFAULT_TTL_MS

      // 1. 反查 session（必须属于当前 user+workspace）
      const session = await prisma.liveBrowserSession.findFirst({
        where: {
          sessionId,
          workspaceId: ctx.workspaceId,
          userId: ctx.userId,
        },
      })
      if (!session) {
        return errorResponse("LiveBrowserSession 不存在或无权访问", 404)
      }

      // 2. 状态校验：stopped/expired/failed 不接受心跳
      if (
        session.status === "stopped" ||
        session.status === "expired" ||
        session.status === "failed"
      ) {
        return errorResponse(`会话已处于终止状态（${session.status}）`, 410)
      }

      // 3. 决策：是否续期
      const now = Date.now()
      const expiresAtMs = session.expiresAt.getTime()
      const shouldRenew = expiresAtMs - now < RENEW_THRESHOLD_MS

      const newExpiresAt = shouldRenew ? new Date(now + extendTtlMs) : session.expiresAt

      // 4. 更新 lastHeartbeatAt（必要时更新 expiresAt）
      const updated = await prisma.liveBrowserSession.update({
        where: { id: session.id },
        data: {
          lastHeartbeatAt: new Date(),
          ...(shouldRenew ? { expiresAt: newExpiresAt } : {}),
        },
        select: {
          sessionId: true,
          lastHeartbeatAt: true,
          expiresAt: true,
          status: true,
        },
      })

      // 5. 写 AuditLog（fire-and-forget，不阻塞主流程）
      const actor = await actorFromSession()
      void writeAuditLog({
        actor,
        action: "browser.session.heartbeat",
        targetType: "browser_session",
        targetId: sessionId,
        detail: shouldRenew
          ? `heartbeat+renew newTtl=${extendTtlMs}ms`
          : "heartbeat",
        riskLevel: "low",
        workspaceId: ctx.workspaceId,
        workflowRunId: session.workflowRunId ?? undefined,
      }).catch(() => {})

      return successResponse({
        sessionId: updated.sessionId,
        status: updated.status,
        lastHeartbeatAt: updated.lastHeartbeatAt,
        expiresAt: updated.expiresAt,
        renewed: shouldRenew,
      })
    } catch (error) {
      logger.error("[browser/sessions/heartbeat] 失败", {
        error: error instanceof Error ? error.message : String(error),
      })
      return errorResponse("心跳失败", 500)
    }
  },
  "MEMBER",
)