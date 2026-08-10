/**
 * DELETE /api/browser/sessions/[sessionId]
 *
 * Phase 5：单独 stop 端点（不依赖 profileId）。
 * 与 POST /api/browser/profiles/[profileId]/stop 并存；
 * 这条路径更简单：客户端只需 sessionId（panel 关闭时调用）。
 *
 * 三域边界：apps/web 路由薄壳。
 * - 反查 LiveBrowserSession（按 sessionId + workspaceId）
 * - 真正关闭 BrowserSession + Browser 进程（与 profiles/[id]/stop 共用逻辑）
 * - 写回 cookie + 清理 registry + 写 AuditLog
 *
 * 与 profiles/[id]/stop 的区别：
 * - 不需要 profileId（如果 session 是从 session-migration-emitter 等内部创建的，可能没有）
 * - 跳过"profile 存在性校验"（profile 可能已被删，session 残留也允许清理）
 */

import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { writeAuditLog, actorFromSession, createAuditEntry, updateAuditEntry } from "@/lib/server/audit"
import { encryptCookies } from "@/lib/server/browser-cookie-crypto"

// 复用 profiles/[id]/stop 的进程内 registry 类型
type SessionHandle = {
  sessionId: string
  workspaceId: string
  userId: string
  profileId: string
  browser: unknown
  browserSession: import("@hermesclaw/openclaw-adapter/browser").BrowserSession
  createdAt: number
}
declare global {
  // eslint-disable-next-line no-var
  var __browserSessionRegistry: Map<string, SessionHandle> | undefined
}
function getSessionRegistry(): Map<string, SessionHandle> {
  if (!globalThis.__browserSessionRegistry) {
    globalThis.__browserSessionRegistry = new Map<string, SessionHandle>()
  }
  return globalThis.__browserSessionRegistry
}

export const DELETE = withRBAC<{ params: Promise<{ sessionId: string }> }>(
  async (_request: Request, ctx: WorkspaceContext, { params }) => {
    const { sessionId } = await params
    if (!sessionId) return errorResponse("缺少 sessionId", 400)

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
    if (
      session.status === "stopped" ||
      session.status === "expired" ||
      session.status === "failed"
    ) {
      return errorResponse(`会话已处于终止状态（${session.status}），无需重复停止`, 409)
    }

    const actor = await actorFromSession()
    const entry = await createAuditEntry({
      actor,
      action: "browser.session.stop",
      targetType: "browser_session",
      targetId: session.sessionId,
      detail: "通过 DELETE /api/browser/sessions/[id] 停止 session",
      riskLevel: "medium",
      workspaceId: ctx.workspaceId,
      triggeredBy: "user",
      contextSnapshot: {
        profileId: session.profileId,
        previousStatus: session.status,
      },
    })

    try {
      // 1. 关闭 BrowserSession + 导出 storageState
      const registry = getSessionRegistry()
      const handle = registry.get(session.sessionId)
      let storageState: string | undefined
      let cookiesPersisted = false

      if (handle) {
        try {
          const closeResult = await handle.browserSession.close()
          storageState = closeResult?.storageState
        } catch (closeErr) {
          logger.warn("[browser/sessions/DELETE] 关闭 BrowserSession 失败（继续清理）", {
            sessionId: session.sessionId,
            error: closeErr instanceof Error ? closeErr.message : String(closeErr),
          })
        }
        try {
          const browser = handle.browser as { close?: () => Promise<unknown> }
          await browser.close?.()
        } catch (killErr) {
          logger.warn("[browser/sessions/DELETE] 关闭 Browser 失败（继续清理）", {
            sessionId: session.sessionId,
            error: killErr instanceof Error ? killErr.message : String(killErr),
          })
        }
        registry.delete(session.sessionId)
      }

      // 2. 写回 cookie
      if (storageState) {
        try {
          const parsed = JSON.parse(storageState) as { cookies?: unknown[] }
          const cookies = Array.isArray(parsed.cookies) ? parsed.cookies : []
          if (cookies.length > 0) {
            const encrypted = encryptCookies(JSON.stringify(parsed), session.workspaceId, session.userId)
            await prisma.browserProfile.update({
              where: { id: session.profileId },
              data: { encryptedCookies: encrypted },
            })
            cookiesPersisted = true
            void writeAuditLog({
              actor,
              action: "browser.cookies.persist",
              targetType: "browser_profile",
              targetId: session.profileId,
              detail: `session=${session.sessionId} cookieCount=${cookies.length}`,
              riskLevel: "high",
              workspaceId: session.workspaceId,
            }).catch(() => {})
          }
        } catch (persistErr) {
          logger.error("[browser/sessions/DELETE] Cookie 回写失败", {
            sessionId: session.sessionId,
            error: persistErr instanceof Error ? persistErr.message : String(persistErr),
          })
        }
      }

      // 3. 更新 Prisma
      const updated = await prisma.liveBrowserSession.update({
        where: { id: session.id },
        data: {
          status: "stopped",
          stoppedAt: new Date(),
          stopReason: "user_delete_endpoint",
          lastHeartbeatAt: new Date(),
        },
      })

      await updateAuditEntry({
        auditId: entry.auditId,
        status: "success",
        detail: `session 已停止: ${updated.sessionId} cookiesPersisted=${cookiesPersisted}`,
      })

      return successResponse({
        sessionId: updated.sessionId,
        status: updated.status,
        stoppedAt: updated.stoppedAt,
        stopReason: updated.stopReason,
        cookiesPersisted,
      })
    } catch (error) {
      await updateAuditEntry({
        auditId: entry.auditId,
        status: "failed",
        detail: `停止失败: ${error instanceof Error ? error.message : "未知错误"}`,
      })
      logger.error("[browser/sessions/DELETE] 停止失败", {
        error: error instanceof Error ? error.message : String(error),
      })
      return errorResponse("停止 live browser session 失败", 500)
    }
  },
  "MEMBER",
)