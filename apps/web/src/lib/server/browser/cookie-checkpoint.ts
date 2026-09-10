/**
 * Cookie Checkpoint —— 动态浏览器登录态的周期性持久化
 *
 * 背景（2026-09-10 根因修复）：
 *   生产环境此前只在「用户显式点面板关闭」这一条路径上回写登录态，且要求承载会话的
 *   Node 进程内 registry 仍然持有句柄。结果是：
 *     - 刷新页面 / 关标签 / 容器重启 / 会话过期 / 蓝绿切流 → 登录态全部丢失；
 *     - VNC 模式 close() 恒返回 {}，登录态**从未**被回写过（审计中
 *       browser.cookies.persist 最后一条停留在 2026-08-07）。
 *   用户表现为"每次打开都是无痕浏览器，每次都要重新登录"。
 *
 * 本模块提供两条互补的持久化通道：
 *   1. startCookieCheckpoint() —— 会话存续期间每 15s 增量 checkpoint（默认实现，
 *      与前端行为解耦，刷新/关标签/网络抖动都不会丢）；
 *   2. persistStorageState()   —— 显式一次性写入，供 stop / reaper / close 路径复用。
 *   3. persistLastUrl()        —— 记录会话当前页面 URL（LiveBrowserSession.lastUrl），
 *      支撑"重开面板恢复上次页面"。与 cookie 回写解耦：只导航未登录时 cookie 不变，
 *      但页面 URL 仍必须被记录（详见该函数注释）。
 *
 * 安全约束：
 *   - 加密 key 由 (workspaceId, ownerUserId) 派生，与解密侧完全一致；
 *     必须传 BrowserProfile.ownerUserId，不能用会话发起人的 userId（两者理论上相等，
 *     但以 profile 归属为准才不会写出"谁都解不开"的密文）。
 *   - 只写非空 cookie 快照：避免新会话尚未登录时用空快照覆盖已有登录态。
 *   - 内容 hash 未变化时不写库、不写审计，避免高频无效写。
 *
 * 三域边界（CLAUDE.md §3.2）：apps/web 集成层基础设施，不进入 kernel / adapter 纯逻辑层。
 */

import crypto from "crypto"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { writeAuditLog } from "@/lib/server/audit"
import type { AuditRiskLevel } from "@/types/harness"
import { encryptCookies } from "@/lib/server/browser-cookie-crypto"

/**
 * checkpoint 默认间隔。
 *
 * 2026-09-10 从 60s 收紧到 15s（用户实测"关闭后立刻重开，cookie 又没了"）：
 *   面板关闭时后端此前收不到通知，登录态最多要等一个 checkpoint 周期才落库；
 *   期间重开会话又会 /clear 清空共享容器 → 表现为"没记住登录"。
 *   现在两头发力：前端关闭面板立即 DELETE（同步回写）+ 周期从 60s 压到 15s。
 */
const DEFAULT_INTERVAL_MS = 15_000

/**
 * 连续失败阈值：达到后停止 checkpoint（会话浏览器已销毁，再跑只是每 15s 刷一条错误日志）。
 * 计数在任一次成功导出后清零。
 */
const MAX_CONSECUTIVE_FAILURES = 5

/** 会话侧导出登录态的最小契约（BrowserSession 的子集，便于单测注入） */
export interface CookieCheckpointBrowserSession {
  exportStorageState?: () => Promise<string | undefined>
  /**
   * 当前页面 URL（可选）。
   * 2026-09-11 新增：用于落库 LiveBrowserSession.lastUrl，
   * 支撑"重开面板恢复上次页面"（治「经常跳出新页面」）。
   */
  currentUrl?: string
}

/**
 * 只接受可恢复的 http/https URL。
 *
 * 排除项都是"看起来像 URL 但不能作为恢复目标"的值：
 *   - `file:///app/start-page.html`：browser-vnc 容器的起始页，恢复它等于没恢复；
 *   - `about:blank`：/session/acquire 的隔离清理会把页面导航到这里；
 *   - 空值 / 超长值。
 */
export function isRestorableLastUrl(url: string | null | undefined): url is string {
  return typeof url === "string" && url.length > 0 && url.length <= 2048 && /^https?:\/\//i.test(url)
}

/**
 * 把会话当前页面 URL 落库到 LiveBrowserSession.lastUrl。
 *
 * 与 cookie 回写解耦：用户可能只导航、没产生新 cookie（甚至还没登录），
 * 此时 cookie hash 未变化，若把 URL 回写塞在 hash 判断之后就会被永久跳过。
 *
 * 条件更新 `OR: [null, not-equals]` 是刻意为之：Prisma 把 `NOT: { lastUrl: url }`
 * 编译成 `NOT (lastUrl = $1)`，而 SQL 里 `NULL = $1` 结果是 NULL（非 TRUE），
 * 于是 lastUrl 为 NULL 的行**永远不会**被更新——恰好是新会话第一次落 URL 的场景。
 *
 * 不抛错：URL 落库失败绝不影响会话主流程。
 */
export async function persistLastUrl(
  sessionId: string,
  url: string | null | undefined,
  reason: string,
): Promise<boolean> {
  if (!isRestorableLastUrl(url)) return false
  // 注意：日志调用刻意放在 try/catch **之外**。
  //   写库成功、logger 却抛错（例如测试 mock 未实现 debug）时，写在 try 内会被
  //   catch 吞掉并返回 false —— 把一个已经成功的落库谎报成失败。日志绝不能决定正确性。
  let updated = false
  try {
    const result = await prisma.liveBrowserSession.updateMany({
      where: {
        sessionId,
        OR: [{ lastUrl: null }, { lastUrl: { not: url } }],
      },
      data: { lastUrl: url },
    })
    updated = result.count > 0
  } catch (err) {
    logger.warn("[cookie-checkpoint] 会话页面 URL 落库失败（不影响会话）", {
      sessionId,
      reason,
      error: err instanceof Error ? err.message : String(err),
    })
    return false
  }
  if (updated) {
    logger.debug("[cookie-checkpoint] 已记录会话页面 URL", { sessionId, reason })
  }
  return updated
}

export interface PersistStorageStateInput {
  /** LiveBrowserSession.sessionId（审计可读） */
  sessionId: string
  /** BrowserProfile.id（Prisma 主键） */
  profileDbId: string
  /** BrowserProfile.profileId（业务 ID，审计可读） */
  profileId: string
  workspaceId: string
  /** BrowserProfile.ownerUserId —— 加解密 key 依据 */
  ownerUserId: string
  /** Playwright storageState 序列化 JSON */
  storageState: string
  /** 触发原因（checkpoint / session_close / session_stop / reaper_expired ...） */
  reason: string
}

export interface PersistStorageStateResult {
  /** 是否真的写入了数据库 */
  persisted: boolean
  /** 快照中的 cookie 条数 */
  cookieCount: number
  /** 跳过原因（诊断用） */
  skippedReason?: "empty_cookies" | "invalid_json" | "db_error"
}

/**
 * 解析 storageState 并统计 cookie 条数（不抛错）。
 */
function parseStorageState(storageState: string): { cookieCount: number } | null {
  try {
    const parsed = JSON.parse(storageState) as { cookies?: unknown }
    if (!parsed || typeof parsed !== "object") return null
    const cookies = Array.isArray(parsed.cookies) ? parsed.cookies : []
    return { cookieCount: cookies.length }
  } catch {
    return null
  }
}

/**
 * 把一份 storageState 快照加密写回 BrowserProfile.encryptedCookies。
 *
 * 不抛错：调用方（stop / reaper / checkpoint）不应因为持久化失败而中断主流程，
 * 但失败会写 logger.error 便于告警。
 */
export async function persistStorageState(
  input: PersistStorageStateInput,
): Promise<PersistStorageStateResult> {
  const parsed = parseStorageState(input.storageState)
  if (!parsed) {
    logger.warn("[cookie-checkpoint] storageState 非法 JSON，跳过回写", {
      sessionId: input.sessionId,
      profileId: input.profileId,
      reason: input.reason,
    })
    return { persisted: false, cookieCount: 0, skippedReason: "invalid_json" }
  }
  // 空 cookie 快照绝不回写：否则新会话尚未登录时会把上一次已保存的登录态抹掉
  if (parsed.cookieCount === 0) {
    return { persisted: false, cookieCount: 0, skippedReason: "empty_cookies" }
  }

  try {
    const encrypted = encryptCookies(input.storageState, input.workspaceId, input.ownerUserId)
    await prisma.browserProfile.update({
      where: { id: input.profileDbId },
      data: { encryptedCookies: encrypted },
    })
  } catch (err) {
    logger.error("[cookie-checkpoint] 登录态回写失败", {
      sessionId: input.sessionId,
      profileId: input.profileId,
      reason: input.reason,
      error: err instanceof Error ? err.message : String(err),
    })
    return { persisted: false, cookieCount: parsed.cookieCount, skippedReason: "db_error" }
  }

  const riskLevel: AuditRiskLevel = "high"
  void writeAuditLog({
    actor: "system",
    action: "browser.cookies.persist",
    targetType: "browser_profile",
    targetId: input.profileId,
    detail: `session=${input.sessionId} cookieCount=${parsed.cookieCount} reason=${input.reason}`,
    riskLevel,
    workspaceId: input.workspaceId,
    triggeredBy: "system",
  }).catch(() => {})

  logger.info("[cookie-checkpoint] 登录态已回写 BrowserProfile", {
    sessionId: input.sessionId,
    profileId: input.profileId,
    cookieCount: parsed.cookieCount,
    reason: input.reason,
  })
  return { persisted: true, cookieCount: parsed.cookieCount }
}

export interface StartCookieCheckpointInput {
  sessionId: string
  profileDbId: string
  profileId: string
  workspaceId: string
  ownerUserId: string
  browserSession: CookieCheckpointBrowserSession
  /** 覆盖默认间隔（测试用） */
  intervalMs?: number
}

export interface CookieCheckpointHandle {
  /** 停止周期性 checkpoint（会话关闭/回收时调用） */
  stop(): void
  /** 立即 checkpoint 一次；返回是否真实写入 */
  checkpointNow(reason: string): Promise<boolean>
  /** 已写入次数（诊断/测试用） */
  persistedCount(): number
}

/**
 * 启动会话级周期性 Cookie checkpoint。
 *
 * 特性：
 *   - 定时器 unref()，不阻止进程退出；
 *   - 上一次未完成时跳过本轮（in-flight 去重），避免慢会话堆积；
 *   - 内容 hash 未变化 → 不写库；
 *   - 任何异常都被吞掉并记日志，绝不影响会话主流程。
 */
export function startCookieCheckpoint(input: StartCookieCheckpointInput): CookieCheckpointHandle {
  const intervalMs = input.intervalMs ?? DEFAULT_INTERVAL_MS
  let lastHash: string | null = null
  let stopped = false
  let inFlight = false
  let persisted = 0
  let timer: ReturnType<typeof setInterval> | null = null

  const exportFn = input.browserSession.exportStorageState
  /** 连续失败计数：浏览器已销毁时停止无意义的重试（避免每 15s 刷日志与占 registry） */
  let consecutiveFailures = 0

  function stopInternal(): void {
    stopped = true
    if (timer) {
      clearInterval(timer)
      timer = null
    }
  }

  async function runOnce(reason: string): Promise<boolean> {
    if (stopped) return false
    if (inFlight) return false
    if (typeof exportFn !== "function") return false

    inFlight = true
    try {
      const storageState = await exportFn.call(input.browserSession)
      if (!storageState) {
        // 导出为空：多为"会话浏览器已销毁"。连续多次即停止 checkpoint。
        consecutiveFailures += 1
        if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
          logger.warn("[cookie-checkpoint] 连续导出失败，停止本会话 checkpoint（浏览器可能已销毁）", {
            sessionId: input.sessionId,
            consecutiveFailures,
          })
          stopInternal()
        }
        return false
      }
      consecutiveFailures = 0

      // 页面 URL 与 cookie 内容互不相关：必须先于 hash 去重落库，
      // 否则"只导航、未产生新 cookie"的会话（cookie hash 不变）永远不会更新 lastUrl。
      await persistLastUrl(input.sessionId, input.browserSession.currentUrl, reason)

      const hash = crypto.createHash("sha256").update(storageState).digest("hex")
      if (hash === lastHash) return false

      const result = await persistStorageState({
        sessionId: input.sessionId,
        profileDbId: input.profileDbId,
        profileId: input.profileId,
        workspaceId: input.workspaceId,
        ownerUserId: input.ownerUserId,
        storageState,
        reason,
      })
      if (result.persisted) {
        lastHash = hash
        persisted += 1
      }
      return result.persisted
    } catch (err) {
      consecutiveFailures += 1
      logger.warn("[cookie-checkpoint] checkpoint 执行异常", {
        sessionId: input.sessionId,
        consecutiveFailures,
        error: err instanceof Error ? err.message : String(err),
      })
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        logger.warn("[cookie-checkpoint] 连续异常达阈值，停止本会话 checkpoint", {
          sessionId: input.sessionId,
        })
        stopInternal()
      }
      return false
    } finally {
      inFlight = false
    }
  }

  if (typeof exportFn === "function") {
    timer = setInterval(() => {
      void runOnce("checkpoint")
    }, intervalMs)
    // 不阻止 Node 进程退出（Next.js 优雅停机场景）
    if (typeof timer.unref === "function") timer.unref()
  }

  return {
    stop(): void {
      stopInternal()
    },
    checkpointNow(reason: string): Promise<boolean> {
      return runOnce(reason)
    },
    persistedCount(): number {
      return persisted
    },
  }
}
