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
import { actorFromSession, createAuditEntry, updateAuditEntry } from "@/lib/server/audit"
import { closeAndPersistBrowserSession } from "@/lib/server/browser/session-lifecycle"
import type { BrowserHandleLike } from "@/lib/server/browser/session-lifecycle"
import { unregisterScreencastSession } from "@/lib/server/browser-screencast-server"
// 2026-09-10：进程内 registry 统一实现（此前本文件重复 declare global 导致类型冲突）
import { getSessionRegistry } from "@/lib/server/browser/session-registry"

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
      const registry = getSessionRegistry()
      const handle = registry.get(session.sessionId)

      // 1.0 2026-09-10：先把会话关联的 profile 读出来，确保加解密 key 与解密侧一致
      //     （decryptCookies 使用 profile.workspaceId + profile.ownerUserId）
      const profile = await prisma.browserProfile.findUnique({
        where: { id: session.profileId },
        select: { profileId: true, ownerUserId: true, workspaceId: true },
      })

      // 1.1 关闭会话 + 回写登录态（统一实现：session-lifecycle.ts）
      //     2026-09-10 修复：VNC 模式 close() 此前恒返回 {}，导致登录态永不回写；
      //     现在在 close() 之前显式 exportStorageState()，并统一走加密落库 + 审计。
      const lifecycle = await closeAndPersistBrowserSession({
        handle: handle as unknown as BrowserHandleLike | undefined,
        sessionId: session.sessionId,
        profileDbId: session.profileId,
        profileId: profile?.profileId ?? session.profileId,
        workspaceId: profile?.workspaceId ?? session.workspaceId,
        ownerUserId: profile?.ownerUserId ?? session.userId,
        reason: "session_close",
        registry: registry as unknown as Map<string, unknown>,
      })
      const cookiesPersisted = lifecycle.cookiesPersisted

      // 1.2 2026-09-10 修复：screencast WS registry 此前从不注销（只增不减 → 内存/句柄泄漏）
      try {
        unregisterScreencastSession(session.sessionId)
      } catch {
        // best-effort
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