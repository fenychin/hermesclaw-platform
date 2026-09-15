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
import { encryptCookies, decryptCookies } from "@/lib/server/browser-cookie-crypto"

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
 * 登录屏障页识别（2026-09-15）。
 *
 * 背景：站点在服务端吊销/过期会话后会把浏览器强制定向到「重新验证身份」页。
 * 这类 URL 若被落进 LiveBrowserSession.lastUrl，重开面板就会直接恢复到
 * 「请重新输入密码」页面 —— 用户即使 cookie 仍然有效，也会误判为
 * 「没记住登录 / 无痕浏览器」（生产实测的误报来源）。
 *
 * 生产实锤样本（LiveBrowserSession 时间线 2026-09-15）：
 *   - https://accounts.google.com/info/sessionexpired （flowName=GlifDesktopChromeSync）
 *   - https://accounts.google.com/v3/signin/challenge/pwd
 *
 * 设计取舍：
 *   - accounts.google.com 整个 host 都是账号/登录域，无正常浏览价值，
 *     恢复到它的任何页面都没有意义，按屏障处理；
 *   - 通用关键字只收录「几乎不可能是用户想停留页」的强特征
 *     （sessionexpired / signin challenge / ServiceLogin），
 *     不收录普通 /login /signin —— 用户主动访问的登录页不算屏障；
 *   - 纯登录域（login.microsoftonline.com / login.live.com）同理整体拦截。
 */
export function isLoginBarrierUrl(url: string): boolean {
  let host = ""
  let path = ""
  try {
    const parsed = new URL(url)
    host = parsed.hostname.toLowerCase()
    path = parsed.pathname.toLowerCase()
  } catch {
    return false
  }
  if (
    host === "accounts.google.com" ||
    host === "login.microsoftonline.com" ||
    host === "login.live.com"
  ) {
    return true
  }
  const joined = `${host}${path}`
  return (
    joined.includes("sessionexpired") ||
    joined.includes("session-expired") ||
    joined.includes("session_expired") ||
    path.includes("/signin/challenge") ||
    path.includes("/servicelogin")
  )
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
 * 登录屏障页（isLoginBarrierUrl）一律跳写：停在屏障页时 checkpoint/close 仍会
 * 周期性触发本函数，若照写会把 lastUrl 污染成「重新输入密码」页，下次打开
 * 面板就恢复到屏障页 —— 跳写让 lastUrl 保留最后一次正常浏览的页面。
 *
 * 不抛错：URL 落库失败绝不影响会话主流程。
 */
export async function persistLastUrl(
  sessionId: string,
  url: string | null | undefined,
  reason: string,
): Promise<boolean> {
  if (!isRestorableLastUrl(url)) return false
  if (isLoginBarrierUrl(url)) {
    logger.debug("[cookie-checkpoint] 登录屏障页不落 lastUrl（保留最后一次正常页面）", {
      sessionId,
      reason,
    })
    return false
  }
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
 * 合并两份 storageState（累加式记忆），而不是用新快照整体覆盖旧快照。
 *
 * 为什么必须合并（2026-09-11 用户实测「无法保存cookie」的根因）：
 *   架构上每建立一次会话都会 /session/acquire —— 物理删除 Cookie 文件 + 重启 Chromium，
 *   容器里的 cookie 罐每次都是空的，登录态**完全依赖**回注这里存下来的快照。
 *   而一份 storageState 只描述"这次会话去过哪些站点"。旧的「整体覆盖 + 仅当 cookieCount===0 才跳过」
 *   策略有两处致命缺陷：
 *     ① 几乎任何页面都会留下 consent/analytics 等无关 cookie，所以 cookieCount 从不为 0，
 *        那个"空快照保护"形同虚设；
 *     ② 于是用户在**登出状态**下结束会话（例如停在某个登录页）时，这份"什么都没有"的快照会
 *        把上一次真正登录成功保存的快照**整体覆盖掉** → 之后每次打开都是未登录，
 *        用户看到的就是"cookie 根本存不下来"。
 *
 * 合并语义：
 *   - 键为 name|domain|path；同键以**新快照**为准（站点改过的 cookie 立即生效）；
 *   - 新快照里**没出现**的旧 cookie 予以保留（本次会话没去过那个站点，无权判定它失效）；
 *   - 新快照里出现但值为空或已过期的同键 cookie 视为**显式登出/失效**，从合并结果中删除
 *     （否则用户主动登出后会被旧 cookie 复活，那是更糟的安全问题）。
 */
function isCookieAlive(cookie: { expires?: unknown }, nowSec: number): boolean {
  const exp = typeof cookie.expires === "number" ? cookie.expires : undefined
  // Playwright 约定：-1 表示 session cookie；undefined 同理视为会话内有效
  if (exp === undefined || exp < 0) return true
  return exp > nowSec
}

function cookieKey(cookie: { name?: unknown; domain?: unknown; path?: unknown }): string {
  const name = typeof cookie.name === "string" ? cookie.name : ""
  const domain = typeof cookie.domain === "string" ? cookie.domain : ""
  const path = typeof cookie.path === "string" ? cookie.path : "/"
  return `${name}|${domain}|${path}`
}

interface StorageStateLike {
  cookies: Array<Record<string, unknown>>
  origins: Array<Record<string, unknown>>
}

export function mergeStorageStates(
  existing: StorageStateLike,
  incomingJson: string,
): { mergedJson: string; cookieCount: number; carriedOver: number; invalidated: number } {
  const incoming = JSON.parse(incomingJson) as { cookies?: unknown; origins?: unknown }
  const incomingCookies = Array.isArray(incoming.cookies)
    ? (incoming.cookies as Array<Record<string, unknown>>)
    : []
  const incomingOrigins = Array.isArray(incoming.origins)
    ? (incoming.origins as Array<Record<string, unknown>>)
    : []

  const nowSec = Math.floor(Date.now() / 1000)
  const map = new Map<string, Record<string, unknown>>()
  let carriedOver = 0
  for (const c of existing.cookies) {
    if (isCookieAlive(c, nowSec)) {
      map.set(cookieKey(c), c)
      carriedOver += 1
    }
  }

  let invalidated = 0
  for (const c of incomingCookies) {
    const key = cookieKey(c)
    const value = typeof c.value === "string" ? c.value : ""
    // 显式失效：站点用「空值 + 已过期」下发登出 → 必须删掉旧 cookie，绝不能被旧值复活
    if (value === "" || !isCookieAlive(c, nowSec)) {
      if (map.delete(key)) invalidated += 1
      continue
    }
    map.set(key, c)
  }

  // origins（localStorage）按 origin 合并：同一 origin 以新值为准并集
  const originMap = new Map<string, Record<string, unknown>>()
  for (const o of existing.origins) {
    const origin = typeof o.origin === "string" ? o.origin : ""
    if (origin) originMap.set(origin, o)
  }
  for (const o of incomingOrigins) {
    const origin = typeof o.origin === "string" ? o.origin : ""
    if (!origin) continue
    const prev = originMap.get(origin)
    const prevLs = Array.isArray(prev?.localStorage) ? (prev?.localStorage as Array<Record<string, unknown>>) : []
    const nextLs = Array.isArray(o.localStorage) ? (o.localStorage as Array<Record<string, unknown>>) : []
    const lsMap = new Map<string, Record<string, unknown>>()
    for (const e of prevLs) {
      const n = typeof e.name === "string" ? e.name : ""
      if (n) lsMap.set(n, e)
    }
    for (const e of nextLs) {
      const n = typeof e.name === "string" ? e.name : ""
      if (n) lsMap.set(n, e)
    }
    originMap.set(origin, { origin, localStorage: [...lsMap.values()] })
  }

  const cookies = [...map.values()]
  return {
    mergedJson: JSON.stringify({ cookies, origins: [...originMap.values()] }),
    cookieCount: cookies.length,
    carriedOver,
    invalidated,
  }
}

/**
 * 读取并解密该 profile 已保存的登录态（失败一律按"空"处理，绝不因此中断持久化）。
 */
async function loadExistingStorageState(
  profileDbId: string,
  workspaceId: string,
  ownerUserId: string,
): Promise<StorageStateLike> {
  try {
    const row = await prisma.browserProfile.findUnique({
      where: { id: profileDbId },
      select: { encryptedCookies: true },
    })
    if (!row?.encryptedCookies) return { cookies: [], origins: [] }
    const json = decryptCookies(row.encryptedCookies, workspaceId, ownerUserId)
    const parsed = JSON.parse(json) as { cookies?: unknown; origins?: unknown }
    return {
      cookies: Array.isArray(parsed?.cookies) ? (parsed.cookies as Array<Record<string, unknown>>) : [],
      origins: Array.isArray(parsed?.origins) ? (parsed.origins as Array<Record<string, unknown>>) : [],
    }
  } catch (err) {
    logger.warn("[cookie-checkpoint] 读取既有登录态失败（按空处理并继续）", {
      profileDbId,
      error: err instanceof Error ? err.message : String(err),
    })
    return { cookies: [], origins: [] }
  }
}

/**
 * 把一份 storageState 快照**合并**进 BrowserProfile.encryptedCookies。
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
  // 空 cookie 快照不写库：没有任何新信息可合并（旧登录态会被 loadExisting 原样保留）
  if (parsed.cookieCount === 0) {
    return { persisted: false, cookieCount: 0, skippedReason: "empty_cookies" }
  }

  // 累加式合并：旧登录态保留 + 新快照覆盖同键 + 显式失效的键删除
  const existing = await loadExistingStorageState(input.profileDbId, input.workspaceId, input.ownerUserId)
  const mergeCandidates = (() => {
    try {
      return mergeStorageStates(existing, input.storageState)
    } catch (err) {
      logger.warn("[cookie-checkpoint] 合并登录态失败，退化为直接使用新快照", {
        sessionId: input.sessionId,
        error: err instanceof Error ? err.message : String(err),
      })
      return { mergedJson: input.storageState, cookieCount: parsed.cookieCount, carriedOver: 0, invalidated: 0 }
    }
  })()

  try {
    const encrypted = encryptCookies(mergeCandidates.mergedJson, input.workspaceId, input.ownerUserId)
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
    return { persisted: false, cookieCount: mergeCandidates.cookieCount, skippedReason: "db_error" }
  }

  const riskLevel: AuditRiskLevel = "high"
  void writeAuditLog({
    actor: "system",
    action: "browser.cookies.persist",
    targetType: "browser_profile",
    targetId: input.profileId,
    detail:
      `session=${input.sessionId} cookieCount=${mergeCandidates.cookieCount} ` +
      `incoming=${parsed.cookieCount} carriedOver=${mergeCandidates.carriedOver} ` +
      `invalidated=${mergeCandidates.invalidated} reason=${input.reason}`,
    riskLevel,
    workspaceId: input.workspaceId,
    triggeredBy: "system",
  }).catch(() => {})

  logger.info("[cookie-checkpoint] 登录态已回写 BrowserProfile", {
    sessionId: input.sessionId,
    profileId: input.profileId,
    cookieCount: mergeCandidates.cookieCount,
    incoming: parsed.cookieCount,
    carriedOver: mergeCandidates.carriedOver,
    invalidated: mergeCandidates.invalidated,
    reason: input.reason,
  })
  return { persisted: true, cookieCount: mergeCandidates.cookieCount }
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
