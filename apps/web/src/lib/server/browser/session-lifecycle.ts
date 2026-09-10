/**
 * Browser Session 生命周期收尾 —— 关闭 + 登录态回写（单一实现，多个路由共用）
 *
 * 2026-09-10 新增原因：
 *   "关闭浏览器会话"此前在 DELETE /api/browser/sessions/[id] 与
 *   POST /api/browser/profiles/[id]/stop 两条路由里行为不一致 ——
 *   后者只改数据库状态，不关浏览器、不回写登录态，会留下
 *   「DB 说已停止、进程仍在跑、cookie 仍在共享容器里」的僵尸会话。
 *   在引入 browser-vnc 独占会话锁之后，这种僵尸会话会一直占着容器锁
 *   （直到 TTL 到期），直接阻塞其他账号使用，因此必须收敛为同一实现。
 *
 * 三域边界（CLAUDE.md §3.2）：apps/web 集成层基础设施。
 */

import { logger } from "@/lib/logger"
import { persistStorageState, persistLastUrl } from "./cookie-checkpoint"

/** 会话对象的最小契约（BrowserSession 的子集，便于单测注入） */
export interface BrowserSessionLike {
  exportStorageState?: () => Promise<string | undefined>
  close?: () => Promise<void | { storageState?: string }>
  /** 当前页面 URL（VNC 模式由导航事件持续更新；img/screencast 模式可能为空） */
  currentUrl?: string
}

/** 进程内 registry 中保存的会话句柄（结构上与各路由的 SessionHandle 兼容） */
export interface BrowserHandleLike {
  sessionId: string
  browserSession: BrowserSessionLike
  browser?: unknown
  stopCookieCheckpoint?: () => void
}

export interface CloseAndPersistInput {
  /** 进程内 registry 句柄；容器重启/多 worker 场景可能为 undefined */
  handle: BrowserHandleLike | undefined
  sessionId: string
  /** BrowserProfile.id（Prisma 主键） */
  profileDbId: string
  /** BrowserProfile.profileId（业务 ID，审计可读） */
  profileId: string
  workspaceId: string
  /** BrowserProfile.ownerUserId —— cookie 加解密 key 依据 */
  ownerUserId: string
  /** 关闭原因（session_close / session_stop / reaper_expired ...） */
  reason: string
  /** 若提供，关闭后从该 registry 中移除 sessionId */
  registry?: Map<string, unknown>
}

export interface CloseAndPersistResult {
  /** 是否成功回写登录态 */
  cookiesPersisted: boolean
  /** 快照中的 cookie 条数 */
  cookieCount: number
  /** 是否真的拿到了会话句柄并执行了关闭 */
  closed: boolean
}

/**
 * 关闭浏览器会话并把登录态回写到 BrowserProfile。
 *
 * 顺序很重要：先停 checkpoint → 再导出 storageState（必须在 context 销毁前）
 * → 关闭会话/浏览器 → 清理 registry → 最后落库。
 *
 * 全程不抛错：任何一步失败都只记日志，保证关闭流程与 DB 状态更新不被阻断
 * （否则会出现"浏览器关了但 DB 仍是 running"的僵尸记录）。
 */
export async function closeAndPersistBrowserSession(
  input: CloseAndPersistInput,
): Promise<CloseAndPersistResult> {
  let storageState: string | undefined
  let closed = false
  /**
   * 关闭前抓取当前页面 URL。
   *
   * 必须在 close() **之前**读取：close 会断开 CDP/销毁 context，之后再问 currentUrl
   * 只能拿到旧值或空值，落库的 lastUrl 就是错的。周期 checkpoint 最长有 15s 延迟，
   * 用户"看完就关"的场景完全可能落在两次 checkpoint 之间，所以这一步是必要的兜底。
   */
  const lastUrl = input.handle?.browserSession.currentUrl

  if (input.handle) {
    // 1) 停止周期性 checkpoint，避免与本次导出并发写库
    try {
      input.handle.stopCookieCheckpoint?.()
    } catch {
      // best-effort
    }

    // 2) close() 之前显式导出登录态（close 之后 context 往往已失效）
    try {
      if (typeof input.handle.browserSession.exportStorageState === "function") {
        storageState = await input.handle.browserSession.exportStorageState()
      }
    } catch (err) {
      logger.warn("[browser-lifecycle] 关闭前导出 storageState 失败（继续关闭）", {
        sessionId: input.sessionId,
        error: err instanceof Error ? err.message : String(err),
      })
    }

    // 3) 关闭会话本体
    try {
      if (typeof input.handle.browserSession.close === "function") {
        const closeResult = await input.handle.browserSession.close()
        storageState = storageState ?? closeResult?.storageState
        closed = true
      }
    } catch (err) {
      logger.warn("[browser-lifecycle] 关闭 BrowserSession 失败（继续清理）", {
        sessionId: input.sessionId,
        error: err instanceof Error ? err.message : String(err),
      })
    }

    // 4) 关闭底层 Browser 进程（img 模式为 Playwright Browser；VNC/screencast 通常为 null）
    try {
      const browser = input.handle.browser as { close?: () => Promise<unknown> } | undefined
      await browser?.close?.()
    } catch (err) {
      logger.warn("[browser-lifecycle] 关闭 Browser 失败（继续清理）", {
        sessionId: input.sessionId,
        error: err instanceof Error ? err.message : String(err),
      })
    }

    // 5) 从进程内 registry 移除，避免句柄泄漏
    try {
      input.registry?.delete(input.sessionId)
    } catch {
      // best-effort
    }
  }

  // 6) 登录态落库（空快照会被 persistStorageState 内部跳过，不会覆盖已有登录态）
  let cookiesPersisted = false
  let cookieCount = 0
  if (storageState) {
    const result = await persistStorageState({
      sessionId: input.sessionId,
      profileDbId: input.profileDbId,
      profileId: input.profileId,
      workspaceId: input.workspaceId,
      ownerUserId: input.ownerUserId,
      storageState,
      reason: input.reason,
    })
    cookiesPersisted = result.persisted
    cookieCount = result.cookieCount
  }

  // 7) 页面 URL 落库（支撑"重开面板恢复上次页面"）。
  //    与 cookie 回写相互独立：即便本次快照为空（未登录）也要记录用户停在哪一页。
  await persistLastUrl(input.sessionId, lastUrl, input.reason)

  return { cookiesPersisted, cookieCount, closed }
}
