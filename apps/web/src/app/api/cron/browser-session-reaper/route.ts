/**
 * GET /api/cron/browser-session-reaper — 动态浏览器会话回收器
 *
 * 2026-09-10 新增（根因修复 P0-4）：
 *   此前 LiveBrowserSession 只有"创建"和"用户手动关闭"两条路径，没有任何过期回收：
 *     - 生产实测：130 行卡在 starting、48 行 failed、仅 18 行 stopped，无一 expired；
 *     - 进程内 registry 句柄、screencast WS registry 条目、浏览器进程均只增不减；
 *     - 会话过期后用户重开 → 新会话，旧会话的登录态从未 checkpoint 过 → 直接丢失。
 *
 * 本回收器做三件事（每 5 分钟一次）：
 *   1. 过期会话（expiresAt < now - 宽限期）→ 先回写登录态，再关闭浏览器，最后标记 expired；
 *   2. registry 僵尸句柄（DB 中已终态 / 已不存在的会话）→ 关闭并移出 registry；
 *   3. 全程写 AuditLog（maintenance.browser-session-reaper.*）+ 汇总指标。
 *
 * 为什么"先回写再关闭"：回收往往发生在异常场景（浏览器崩溃/容器重启前），
 *   登录态只有这一刻能救回来，顺序反了就永久丢失。
 *
 * 鉴权：Bearer CRON_SECRET（与其它 /api/cron/* 一致）
 * 频率：每 5 分钟（docker/crontab）
 */

import { ApiResponse } from "@/lib/server/api-response"
import { writeAuditLog } from "@/lib/server/audit"
import { SYSTEM_WORKSPACE_ID } from "@/lib/server/system-workspace"
import { logger } from "@/lib/logger"
import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { verifyCronSecret } from "@/lib/server/cron-auth"
import { closeAndPersistBrowserSession } from "@/lib/server/browser/session-lifecycle"
import type { BrowserHandleLike } from "@/lib/server/browser/session-lifecycle"
import { getSessionRegistry } from "@/lib/server/browser/session-registry"
import { unregisterScreencastSession } from "@/lib/server/browser-screencast-server"

/** 单次最多回收的会话数（避免一次扫描把 DB/事件循环打满） */
const MAX_REAP_PER_RUN = 50
/** 宽限期：expiresAt 过期后再等 2 分钟才回收，避开与心跳续期竞争 */
const GRACE_MS = 2 * 60 * 1000
/**
 * 心跳僵尸阈值（2026-09-10 新增）：
 *   新版前端每 15s 发一次心跳；连续 5 分钟没有心跳即视为"客户端早已消失"，
 *   即使 expiresAt 未到也回收 —— 关键是**释放共享容器独占锁**，避免僵尸长期占位
 *   （真实事故：VNC 面板关闭不通知后端 + checkpoint 续期锁，导致占锁 27 分钟）。
 */
const STALE_HEARTBEAT_MS = 5 * 60 * 1000
/** registry 僵尸句柄的最小年龄（避免处理刚刚建立、DB 尚未更新的会话） */
const STALE_HANDLE_MIN_AGE_MS = 60 * 1000

interface ReapResult {
  scanned: number
  expired: number
  closed: number
  cookiesPersisted: number
  zombieHandlesClosed: number
}

export async function GET(req: Request) {
  try {
    const authError = verifyCronSecret(req)
    if (authError) return authError

    const now = Date.now()
    const cutoff = new Date(now - GRACE_MS)
    // 心跳僵尸阈值：新版前端每 15s 心跳一次；连续 5 分钟无心跳即视为客户端早已消失，
    // 即使 expiresAt 未到也回收（关键：释放共享容器独占锁，避免僵尸长期占位）。
    const staleHeartbeatCutoff = new Date(now - STALE_HEARTBEAT_MS)
    const registry = getSessionRegistry()

    const expiredSessions = await prisma.liveBrowserSession.findMany({
      where: {
        status: { in: ["starting", "running", "idle"] },
        OR: [
          { expiresAt: { lt: cutoff } },
          { lastHeartbeatAt: { lt: staleHeartbeatCutoff } },
        ],
      },
      orderBy: { expiresAt: "asc" },
      take: MAX_REAP_PER_RUN,
      include: {
        profile: { select: { profileId: true, ownerUserId: true, workspaceId: true } },
      },
    })

    const result: ReapResult = {
      scanned: expiredSessions.length,
      expired: 0,
      closed: 0,
      cookiesPersisted: 0,
      zombieHandlesClosed: 0,
    }

    const activeSessionIds = new Set<string>(expiredSessions.map((s) => s.sessionId))

    for (const session of expiredSessions) {
      const handle = registry.get(session.sessionId)
      // 触发原因区分（便于排查）：到期回收 vs 心跳僵尸回收
      const isExpired = session.expiresAt.getTime() < cutoff.getTime()
      const reapReason = isExpired ? "reaper_expired" : "reaper_stale_heartbeat"
      const lifecycle = await closeAndPersistBrowserSession({
        handle: handle as unknown as BrowserHandleLike | undefined,
        sessionId: session.sessionId,
        profileDbId: session.profileId,
        profileId: session.profile?.profileId ?? session.profileId,
        workspaceId: session.profile?.workspaceId ?? session.workspaceId,
        ownerUserId: session.profile?.ownerUserId ?? session.userId,
        reason: reapReason,
        registry: registry as unknown as Map<string, unknown>,
      })
      try {
        unregisterScreencastSession(session.sessionId)
      } catch {
        // best-effort
      }

      await prisma.liveBrowserSession
        .update({
          where: { id: session.id },
          data: {
            status: "expired",
            stoppedAt: new Date(),
            stopReason: reapReason,
          },
        })
        .catch((err: unknown) => {
          logger.warn("[browser-session-reaper] 标记 expired 失败", {
            sessionId: session.sessionId,
            error: err instanceof Error ? err.message : String(err),
          })
        })

      result.expired += 1
      if (lifecycle.closed) result.closed += 1
      if (lifecycle.cookiesPersisted) result.cookiesPersisted += 1
    }

    // 第二遍：清理 registry 中的僵尸句柄（DB 中已终态 / 不存在的会话）
    if (registry.size > 0) {
      for (const [sessionId, handle] of Array.from(registry.entries())) {
        if (activeSessionIds.has(sessionId)) continue
        // 年龄保护：刚建立的会话可能 DB 尚未落状态
        if (now - (handle.createdAt ?? 0) < STALE_HANDLE_MIN_AGE_MS) continue

        const row = await prisma.liveBrowserSession
          .findFirst({
            where: { sessionId },
            select: {
              id: true,
              status: true,
              profileId: true,
              workspaceId: true,
              userId: true,
              expiresAt: true,
              profile: { select: { profileId: true, ownerUserId: true, workspaceId: true } },
            },
          })
          .catch(() => null)

        const stillActive =
          row &&
          ["starting", "running", "idle"].includes(row.status) &&
          row.expiresAt.getTime() > now

        if (stillActive) continue

        const lifecycle = await closeAndPersistBrowserSession({
          handle: handle as unknown as BrowserHandleLike,
          sessionId,
          profileDbId: row?.profileId ?? handle.profileId,
          profileId: row?.profile?.profileId ?? handle.profileId,
          workspaceId: row?.profile?.workspaceId ?? handle.workspaceId,
          ownerUserId: row?.profile?.ownerUserId ?? handle.userId,
          reason: "reaper_zombie_handle",
          registry: registry as unknown as Map<string, unknown>,
        })
        try {
          unregisterScreencastSession(sessionId)
        } catch {
          // best-effort
        }
        result.zombieHandlesClosed += 1
        if (lifecycle.cookiesPersisted) result.cookiesPersisted += 1
        logger.info("[browser-session-reaper] 回收僵尸会话句柄", {
          sessionId,
          dbStatus: row?.status ?? "missing",
        })
      }
    }

    void writeAuditLog({
      actor: "system",
      action: "maintenance.browser-session-reaper.completed",
      targetType: "cron",
      targetId: "browser-session-reaper",
      detail:
        `scanned=${result.scanned} expired=${result.expired} closed=${result.closed} ` +
        `cookiesPersisted=${result.cookiesPersisted} zombieHandles=${result.zombieHandlesClosed}`,
      riskLevel: "low",
      workspaceId: SYSTEM_WORKSPACE_ID,
      contextSnapshot: { ...result },
    })

    return ApiResponse.ok(result)
  } catch (err) {
    const message = err instanceof Error ? err.message : undefined
    logger.error("CRON browser-session-reaper: failed", { error: message })

    void writeAuditLog({
      actor: "system",
      action: "maintenance.browser-session-reaper.failed",
      targetType: "cron",
      targetId: "browser-session-reaper",
      detail: `Browser session reaper failed: ${message}`,
      riskLevel: "medium",
      workspaceId: SYSTEM_WORKSPACE_ID,
    })

    return NextResponse.json(
      {
        success: false,
        error: { code: "CRON_BROWSER_SESSION_REAPER_FAILED", message: message || "Cron execution failed" },
      },
      { status: 200 },
    )
  }
}
