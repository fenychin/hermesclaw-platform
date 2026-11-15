/**
 * VNC Browser Session —— 通过 CDP 连接 Docker 容器内的 Chromium
 *
 * Phase 5.8：完整浏览器功能方案。
 *
 * 与 createPlaywrightSession 的区别：
 * - 不在本地启动 Chromium，而是连接已运行的 Docker 容器（browser-vnc）
 * - 容器内 Chromium 非 headless，配合 Xvfb+x11vnc+websockify 提供完整 VNC 交互
 * - 用户可通过 noVNC 前端直接操作浏览器（支持登录、验证码、滑块等人工验证）
 *
 * 连接流程：
 *   1. 通过 chromium.connectOverCDP(cdpEndpoint) 连接容器内 Chromium
 *   2. 获取默认 context + page
 *   3. 返回 BrowserSession 接口（与 playwright-session.ts 一致）
 *
 * 环境变量：
 *   - BROWSER_VNC_CDP_ENDPOINT：CDP 端点（默认 http://localhost:9222）
 *   - BROWSER_VNC_WS_URL：noVNC WebSocket 端点（默认 ws://localhost:6080）
 */

import type { Browser, BrowserContext, CDPSession, Page } from "playwright-core"
import { chromium } from "playwright-core"
import type {
  BrowserSession,
  BrowserPageContent,
  BrowserInputDescriptor,
  BrowserClickableDescriptor,
  ScreenshotOptions,
} from "./types"

/** VNC session 创建依赖 */
export interface VncSessionDeps {
  /** CDP 端点 URL（如 http://localhost:9222） */
  cdpEndpoint: string
  /** noVNC WebSocket 端点（如 ws://localhost:6080，供前端连接） */
  vncWsUrl: string
  /** 会话 ID（由调用方注入，默认空字符串） */
  sessionId?: string
  /**
   * BrowserProfile ID（用于区分不同用户/画像的隔离前缀与审计）。
   * 传入后会在会话建立时清空共享容器内残留的全局 Cookie，并按需注入
   * 当前 profile 自己的 cookie，阻断「共享容器导致的跨用户登录态残留」。
   */
  profileId?: string
  /**
   * 是否清空共享容器内残留的全局 Cookie（默认 true）。
   *
   * VNC 容器内的 Chromium 是全局共享实例 + 共享 user-data-dir，
   * 上一个用户 / 管理员登录的站点 Cookie 会残留在容器内。
   * 会话建立时通过 CDP `Network.clearBrowserCookies` 清空，避免新用户
   * 直接看到他人登录态。此操作会同时清掉容器内持久化的全部 Cookie，
   * 属于 VNC 共享模式的必要隔离手段。
   */
  clearSharedState?: boolean
  /**
   * 当前 profile 的已解密 Cookie（可选，来自 BrowserProfile.encryptedCookies）。
   * 提供时通过 `Storage.setCookies` 注入到默认 context，替代对共享容器
   * 持久化状态的依赖，让每个用户的会话只携带自己的登录态。
   */
  cookies?: Array<{
    name: string
    value: string
    domain: string
    path: string
    expires?: number
    httpOnly?: boolean
    secure?: boolean
    sameSite?: "Strict" | "Lax" | "None"
  }>
  /**
   * 上次会话停留的页面 URL（可选，仅接受 http/https）。
   *
   * 2026-09-11 修复「经常跳出新页面」：
   *   建立 VNC 会话时会先 /session/acquire —— 该调用会物理删除 Cookie 文件并
   *   `pkill chromium`，容器随后按 supervisord 配置里的
   *   `--start-url=file:///app/start-page.html` 重新拉起浏览器。结果就是用户
   *   每次打开面板都被丢回起始页，之前正在看的页面凭空消失（用户描述为
   *   "经常跳出新页面"）。
   *   传入本字段后，会在 profile cookie 注入完成之后把页面导航回上次的位置，
   *   使"关闭再打开"回到原处而不是回到起始页。
   *
   * 安全与健壮性：只接受 http/https（容器内置起始页 file:///app/start-page.html、
   *   about:blank、空值一律忽略），避免把浏览器导回起始页或空白页而让修复失效。
   */
  initialUrl?: string
}

/**
 * 是否是可恢复的页面 URL（供"恢复上次页面"使用）。
 *
 * 只接受 http/https：容器起始页是 `file:///app/start-page.html`，
 * 且隔离清理会把页面导航到 `about:blank`；这两者与空值都必须排除，
 * 否则"恢复上次页面"会照旧把用户带回起始页/空白页，问题依旧存在。
 */
export function isRestorableUrl(url: string | null | undefined): url is string {
  return typeof url === "string" && url.length > 0 && url.length <= 2048 && /^https?:\/\//i.test(url)
}

/**
 * VNC Cookie 清理/会话锁服务地址与令牌。
 *
 * 2026-09-10 安全加固：
 *   - 之前该服务监听 0.0.0.0:8081 且无任何鉴权，同 docker 网络内任意容器
 *     都能 POST /clear 清空所有人的 cookie 并杀掉浏览器（跨租户破坏 + DoS）。
 *   - 现在统一走带令牌的 /session/acquire（同时完成"清空共享残留 + 独占锁"），
 *     令牌通过 BROWSER_VNC_CLEAR_TOKEN 注入，与应用侧同源。
 */
const VNC_CLEAR_SERVICE_URL = (process.env.BROWSER_VNC_CLEAR_URL ?? "http://browser-vnc:8081").replace(/\/+$/, "")
const VNC_CLEAR_SERVICE_TOKEN = process.env.BROWSER_VNC_CLEAR_TOKEN ?? ""
/**
 * 独占会话锁 TTL。超过该时长未刷新则视为持有者已死亡，允许新会话抢占。
 * 必须大于"会话建立 + 心跳 checkpoint 间隔"，默认 40 分钟（会话默认 30 分钟）。
 */
const VNC_SESSION_LOCK_TTL_MS = Number(process.env.BROWSER_VNC_SESSION_TTL_MS ?? 40 * 60_000)
/**
 * 无法清空共享容器残留状态时是否拒绝建立会话（fail-closed）。
 *
 * browser-vnc 内的 Chromium 是全局共享实例：不清空上一个用户残留的 cookie，
 * 新用户会直接继承他人登录态（2026-08-13 凭证泄漏事故同源风险）。
 * 默认 fail-closed —— 注意这不是新增故障面：清理服务与 CDP 端点在同一个容器，
 * 清理服务不可达时 connectOverCDP 通常同样不可达。
 * 仅在灰度/排障时可用 BROWSER_VNC_ALLOW_UNCLEARED=true 临时放开。
 */
const VNC_ALLOW_UNCLEARED = process.env.BROWSER_VNC_ALLOW_UNCLEARED === "true"

/** VNC 容器被其他会话独占时抛出的错误（上层据此返回业务语言提示，而非 500）。 */
export class VncSessionBusyError extends Error {
  readonly holderSessionId: string
  constructor(holderSessionId: string) {
    super(
      `浏览器容器当前正被另一个会话占用（holder=${holderSessionId || "unknown"}）。` +
      `共享容器模式下同一时间只允许一个账号使用，以保证 Cookie 严格隔离。`,
    )
    this.name = "VncSessionBusyError"
    this.holderSessionId = holderSessionId
  }
}

/**
 * 确保 CDP/VNC 端点主机绕过出站代理（2026-10-19 生产修复）。
 *
 * 背景：生产 app 容器注入 HTTP_PROXY/HTTPS_PROXY（跨境 API 出站），而 Playwright
 * 的 proxy-from-env 对 NO_PROXY 的匹配规则是「无前导点的条目 = 仅精确匹配主机名」
 * —— NO_PROXY 里的 `hermes` 匹配不到动态画像容器名 `hermes-browser-<id>`，
 * connectOverCDP 的 `http://hermes-browser-<id>:9222` 被转发给出站代理
 *（代理无法解析 docker 内网主机名）→ 503，创建实时浏览器 session 失败。
 *
 * 修复：proxy-from-env 每次调用实时读取 process.env（无缓存），连接前把端点主机
 * 精确追加进 NO_PROXY 即可靠绕过（精确条目 = 主机名自身 → 不走代理）。
 * 追加按条目去重；进程生命周期内随画像数量线性增长（条目极短，无实际影响）。
 */
export function ensureHostBypassesProxy(endpoint: string): void {
  let host: string
  try {
    host = new URL(endpoint).hostname
  } catch {
    return
  }
  if (!host) return
  const key = process.env.no_proxy !== undefined ? "no_proxy" : "NO_PROXY"
  const current = process.env[key] ?? ""
  const entries = current.split(/[,\s]/).filter(Boolean)
  if (entries.includes(host)) return
  process.env[key] = entries.length ? `${entries.join(",")},${host}` : host
}

/** 构造清理服务请求头（令牌可选，未配置时保持向后兼容）。 */
function vncServiceHeaders(): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json" }
  if (VNC_CLEAR_SERVICE_TOKEN) headers["X-Clear-Token"] = VNC_CLEAR_SERVICE_TOKEN
  return headers
}

type AcquireOutcome = "acquired" | "legacy-cleared"

/**
 * 独占获取共享浏览器容器：
 *   1. POST /session/acquire —— 服务端加锁成功后才清空残留 cookie 并重启 Chromium
 *   2. 服务端返回 404（旧版容器无该端点）→ 回退到旧 POST /clear 行为
 *
 * 失败语义：
 *   - 409：容器被其他活跃会话占用 → 抛 VncSessionBusyError（上层给业务语言提示）
 *   - 其他失败：默认 fail-closed 抛错；BROWSER_VNC_ALLOW_UNCLEARED=true 时仅告警继续
 */
async function acquireSharedBrowserContainer(sessionId: string, profileId: string | undefined): Promise<AcquireOutcome> {
  const doLegacyClear = async (): Promise<AcquireOutcome | null> => {
    try {
      const res = await fetch(`${VNC_CLEAR_SERVICE_URL}/clear`, {
        method: "POST",
        headers: vncServiceHeaders(),
        signal: AbortSignal.timeout(20_000),
      })
      if (!res.ok) {
        console.warn(`[vnc-session] 旧版 /clear 返回 ${res.status} (sessionId=${sessionId})`)
        return null
      }
      const result = (await res.json().catch(() => null)) as { chromium_killed?: boolean } | null
      if (result?.chromium_killed) {
        await new Promise((r) => setTimeout(r, 3000))
      }
      return "legacy-cleared"
    } catch (err) {
      console.warn("[vnc-session] 旧版 /clear 调用失败:", err)
      return null
    }
  }

  try {
    const res = await fetch(`${VNC_CLEAR_SERVICE_URL}/session/acquire`, {
      method: "POST",
      headers: vncServiceHeaders(),
      body: JSON.stringify({ sessionId, profileId, ttlMs: VNC_SESSION_LOCK_TTL_MS }),
      signal: AbortSignal.timeout(25_000),
    })
    if (res.status === 404) {
      // 旧版容器：无独占锁端点，回退旧行为（可用性优先，保持与部署前一致）
      console.log(`[vnc-session] 清理服务无 /session/acquire（旧版容器），回退 /clear (sessionId=${sessionId})`)
      const legacy = await doLegacyClear()
      if (legacy) return legacy
      if (VNC_ALLOW_UNCLEARED) return "legacy-cleared"
      throw new Error("无法清空共享浏览器容器的残留登录态（旧版清理服务不可用），已拒绝建立会话以避免跨账号 Cookie 泄漏")
    }
    if (res.status === 409) {
      const body = (await res.json().catch(() => null)) as { holder?: string } | null
      throw new VncSessionBusyError(body?.holder ?? "")
    }
    if (!res.ok) {
      console.warn(`[vnc-session] /session/acquire 返回 ${res.status} (sessionId=${sessionId})`)
      if (VNC_ALLOW_UNCLEARED) return "legacy-cleared"
      throw new Error(`无法独占共享浏览器容器（HTTP ${res.status}），已拒绝建立会话以避免跨账号 Cookie 泄漏`)
    }
    const result = (await res.json().catch(() => null)) as { chromium_killed?: boolean; cookies_deleted?: number } | null
    console.log(
      `[vnc-session] 已独占共享容器并清空残留状态: cookies_deleted=${result?.cookies_deleted ?? 0}, chromium killed=${result?.chromium_killed ?? false} (sessionId=${sessionId}, profileId=${profileId ?? "?"})`,
    )
    if (result?.chromium_killed) {
      await new Promise((r) => setTimeout(r, 3000))
    }
    return "acquired"
  } catch (err) {
    if (err instanceof VncSessionBusyError) throw err
    console.warn("[vnc-session] /session/acquire 调用失败:", err)
    if (VNC_ALLOW_UNCLEARED) {
      console.warn("[vnc-session] BROWSER_VNC_ALLOW_UNCLEARED=true：跳过隔离清理继续建立会话（不推荐）")
      return "legacy-cleared"
    }
    throw new Error(
      "共享浏览器容器的隔离清理服务不可达，已拒绝建立会话以避免跨账号 Cookie 泄漏。" +
      "请确认 browser-vnc 容器运行正常后重试。",
    )
  }
}

/** 释放共享浏览器容器独占锁（会话关闭时调用；失败不阻塞关闭流程）。 */
async function releaseSharedBrowserContainer(sessionId: string): Promise<void> {
  try {
    const res = await fetch(`${VNC_CLEAR_SERVICE_URL}/session/release`, {
      method: "POST",
      headers: vncServiceHeaders(),
      body: JSON.stringify({ sessionId }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok && res.status !== 404) {
      console.warn(`[vnc-session] /session/release 返回 ${res.status} (sessionId=${sessionId})`)
    }
  } catch (err) {
    // 释放失败不阻塞：锁会因 TTL 到期自动失效
    console.warn("[vnc-session] /session/release 调用失败（锁将由 TTL 自动过期）:", err)
  }
}

/** 续期独占锁（由周期性 checkpoint 触发；失败不阻塞）。 */
async function refreshSharedBrowserContainer(sessionId: string): Promise<void> {
  try {
    await fetch(`${VNC_CLEAR_SERVICE_URL}/session/refresh`, {
      method: "POST",
      headers: vncServiceHeaders(),
      body: JSON.stringify({ sessionId, ttlMs: VNC_SESSION_LOCK_TTL_MS }),
      signal: AbortSignal.timeout(8_000),
    })
  } catch {
    // best-effort：锁 TTL 到期后会自然失效
  }
}

/**
 * 强制释放共享容器独占锁（批量）。
 *
 * 用途（2026-09-10）：僵尸持有者接管。共享容器锁是**全局**的，
 * 若某个旧会话的心跳早已停止（客户端关闭/崩溃，且面板未通知后端），
 * 它的锁会把所有新会话挡在 409 之外，用户看到的是「提示被占用但实际没人用」。
 * apps/web 在建立新会话前会调用本函数释放这些"心跳已死"的会话锁。
 *
 * 注意：调用方必须先确认这些会话确实没有客户端（例如 lastHeartbeatAt 超时），
 * 否则会误踢正在使用的会话。
 */
export async function forceReleaseVncContainerLock(sessionIds: string[]): Promise<void> {
  for (const sid of sessionIds) {
    if (!sid) continue
    await releaseSharedBrowserContainer(sid)
  }
}

/**
 * 创建 VNC BrowserSession —— 连接 Docker 容器内已运行的 Chromium
 *
 * 用法：
 *   const session = await createVncBrowserSession({
 *     cdpEndpoint: "http://localhost:9222",
 *     vncWsUrl: "ws://localhost:6080",
 *   })
 *   await session.goto("https://www.youtube.com")
 */
export async function createVncBrowserSession(deps: VncSessionDeps): Promise<BrowserSession> {
  const { cdpEndpoint, vncWsUrl, sessionId } = deps

  // 0. 安全隔离（2026-08-11 彻底修复 / 2026-09-10 独占锁加固）：
  //    每个 session 建立前，先独占共享容器（清空残留 Cookie + 重启 Chromium）。
  //    CDP Network.clearBrowserCookies 只能清内存 cookie，Chrome 在页面导航时
  //    会从磁盘 SQLite 重新加载旧 cookie，导致跨用户登录态泄漏。
  //    必须物理删除 Cookies 文件 + 重启 Chromium 才能彻底解决。
  //
  //    2026-09-10 起改为 /session/acquire：加锁成功才清理，避免"用户 B 建会话
  //    把用户 A 正在使用的 cookie 清掉"以及"两个会话共用一个 Cookie 罐互相污染
  //    并互相回写对方 cookie"的跨账号泄漏闭环。
  if (deps.clearSharedState !== false) {
    await acquireSharedBrowserContainer(sessionId ?? "", deps.profileId)
  }

  // 1. 通过 CDP 连接容器内 Chromium
  //    先确保端点主机绕过出站代理（HTTP_PROXY 注入环境下 docker 内网主机名
  //    会被转发给代理 → 503，2026-10-19 生产修复，见 ensureHostBypassesProxy）
  ensureHostBypassesProxy(cdpEndpoint)
  const browser: Browser = await chromium.connectOverCDP(cdpEndpoint, {
    timeout: 15_000,
  })

  // 2. 获取默认 context（CDP 连接时已有一个默认 context）
  const contexts = browser.contexts()
  const context: BrowserContext = contexts[0] ?? (await browser.newContext())
  const pages = context.pages()
  const page: Page = pages[0] ?? (await context.newPage())

  // 3. 安全隔离：清空共享容器内残留的全局 Cookie（阻断跨用户登录态残留）
  //    VNC 容器的 Chromium 是全局共享实例 + 共享 user-data-dir，
  //    上一个用户登录的站点 Cookie 若不清理，会直接暴露给下一个连接的用户。
  //    通过 browser-level CDP `Network.clearBrowserCookies` 清空内存 Cookie，
  //    然后导航到 about:blank 阻止 Chrome 从磁盘 SQLite 重新加载旧 cookie。
  //    注意：磁盘 Cookie 文件的清理由容器启动脚本 start.sh 在每次重建时负责。
  if (deps.clearSharedState !== false) {
    try {
      const cdp: CDPSession = await browser.newBrowserCDPSession()
      await cdp.send("Network.clearBrowserCookies", {})
      await cdp.send("Network.clearBrowserCache", {})
      await cdp.detach()
      console.log(
        `[vnc-session] 已清空共享容器全局 Cookie/Cache (sessionId=${sessionId ?? "?"}, profileId=${deps.profileId ?? "?"})`,
      )
      // 阻止 Chrome 立即从磁盘 SQLite 重新加载持久化 cookie：
      // 清空内存 cookie 后若页面立即发起请求，Chrome 会从磁盘读回旧 cookie。
      // 导航到 about:blank 确保当前 page 不触发任何域名请求。
      if (page.url() !== "about:blank") {
        await page.goto("about:blank", { timeout: 5000 }).catch(() => {})
      }
    } catch (err) {
      console.warn("[vnc-session] 清空共享容器 Cookie 失败（best-effort）:", err)
    }
  }

  // 4. 按当前 profile 注入其自己的 cookie（替代对共享容器持久化状态的依赖）
  if (deps.cookies && deps.cookies.length > 0) {
    try {
      await context.addCookies(
        deps.cookies.map((c) => ({
          name: c.name,
          value: c.value,
          domain: c.domain,
          path: c.path,
          expires: c.expires,
          httpOnly: c.httpOnly,
          secure: c.secure,
          sameSite: c.sameSite,
        })),
      )
      console.log(
        `[vnc-session] 已注入 profile cookie ${deps.cookies.length} 条 (sessionId=${sessionId ?? "?"}, profileId=${deps.profileId ?? "?"})`,
      )
    } catch (err) {
      console.warn("[vnc-session] 注入 profile cookie 失败（best-effort）:", err)
    }
  }

  // 5. 恢复上次会话停留的页面（2026-09-11 治「经常跳出新页面」；
  //    2026-11-06 改为后台恢复，不再阻塞会话建立）
  //    必须在 cookie 注入之后：先带着登录态打开目标站点，用户才不需要重新登录；
  //    顺序颠倒会先以未登录状态加载一次目标站点，既慢又可能触发风控。
  //    注意 page 此时可能停在 about:blank 或 file:///app/start-page.html
  //    （acquire 的隔离清理与容器起始页都会导致），所以这一步是"导航覆盖"而非"渲染"。
  //
  //    为何不阻塞：lastUrl 常是境外站点，代理节点故障时 page.goto 会挂满整个超时
  //    （生产实测 "恢复上次页面失败: Timeout 20000ms exceeded"），这 20s 之前直接
  //    叠加在「打开动态浏览器」的响应时间上。改为后台导航：面板立即可用，恢复完成
  //    后由 trackPage 的 framenavigated 监听同步 currentUrl / lastUrl。
  if (isRestorableUrl(deps.initialUrl)) {
    const restoreUrl = deps.initialUrl
    void page
      .goto(restoreUrl, { timeout: 12_000, waitUntil: "domcontentloaded" })
      .then(() => {
        console.log(
          `[vnc-session] 后台恢复上次页面成功: ${restoreUrl} (sessionId=${sessionId ?? "?"}, profileId=${deps.profileId ?? "?"})`,
        )
      })
      .catch((err: unknown) => {
        // 恢复失败不影响会话可用性：用户仍可在起始页继续操作
        console.warn(`[vnc-session] 后台恢复上次页面失败（保留起始页）: ${restoreUrl} (sessionId=${sessionId ?? "?"})`, err)
      })
  }

  // 6. 跟踪当前 URL（Playwright 的 connectOverCDP 不会自动更新 page.url()）
  let _currentUrl: string = page.url()

  /**
   * 导出登录态（内部实现）。必须在 browser.close() / context 失效之前调用。
   *
   * 注意：这里导出的是**共享容器当前 context** 的 cookie 全量快照。由于
   * /session/acquire 保证同一时刻只有一个活跃会话，该快照只会包含
   * 「本次会话注入的 profile cookie + 本次会话新获得的登录态」，不会混入他人 cookie。
   */
  async function exportStorageStateInternal(): Promise<string | undefined> {
    try {
      const state = await context.storageState()
      const cookieCount = Array.isArray(state?.cookies) ? state.cookies.length : 0
      console.log(
        `[vnc-session] 导出 storageState: cookieCount=${cookieCount} (sessionId=${sessionId ?? "?"}, profileId=${deps.profileId ?? "?"})`,
      )
      return JSON.stringify(state)
    } catch (err) {
      console.warn("[vnc-session] 导出 storageState 失败（将由上层降级处理）:", err)
      return undefined
    }
  }

  // 7. 返回 BrowserSession 接口（与 playwright-session.ts 实现一致）
  const session: BrowserSession = {
    sessionId: sessionId ?? "", // 由调用方通过 deps.sessionId 注入
    currentUrl: _currentUrl,
    liveViewerUrl: vncWsUrl, // VNC 模式下 viewerUrl 指向 noVNC WebSocket
    viewerWsUrl: vncWsUrl,
    cdpEndpoint,

    async close() {
      // 2026-09-10 修复（Cookie 记忆闭环）：关闭前导出 storageState。
      //   之前 VNC 模式 close() 恒返回 {} → apps/web 永远拿不到 storageState
      //   → BrowserProfile.encryptedCookies 永不更新 → 每次打开都要重新登录。
      const storageState = await exportStorageStateInternal()
      try {
        // CDP 连接模式下，close() 仅断开连接，不关闭容器内浏览器
        await browser.close()
      } catch {
        // 忽略关闭错误
      }
      // 释放共享容器独占锁，让下一个账号可以立刻建立会话（失败由 TTL 兜底）
      await releaseSharedBrowserContainer(sessionId ?? "")
      return { storageState }
    },

    /**
     * 导出当前会话登录态（Playwright storageState JSON：{ cookies, origins }）。
     *
     * ⚠️ 2026-09-10 修复：这里**不再**顺带续期共享容器独占锁。
     *   把"Cookie 持久化"（该周期性一直做）与"租约续期"（必须由客户端存活信号驱动）
     *   混在同一个方法里，真实事故是：客户端早已关闭、锁却被每 60s 续期一次，
     *   实测稳定占锁 27 分钟，把所有账号挡在 409「容器被占用」之外。
     *   续期改由 apps/web 的心跳路由显式调用 renewLease()。
     */
    async exportStorageState(): Promise<string | undefined> {
      return exportStorageStateInternal()
    },

    /**
     * 续期共享容器独占锁（仅"确认客户端仍在线"的路径可调用）。
     * apps/web 的 /api/browser/sessions/[id]/heartbeat 每 15s 调一次；
     * 客户端消失后心跳停止 → 锁 TTL 到期 → 其它账号立即接管；
     * 服务端另有"无 VNC 客户端连接 10s 即回收"的看门狗兜底。
     */
    async renewLease(): Promise<void> {
      await refreshSharedBrowserContainer(sessionId ?? "")
    },

    async goto(url, options) {
      await page.goto(url, {
        timeout: options?.timeoutMs ?? 30_000,
        waitUntil: options?.waitUntil ?? "domcontentloaded",
      })
      _currentUrl = page.url()
      session.currentUrl = _currentUrl
    },

    async getContent() {
      const html = await page.content()
      const title = await page.title()
      _currentUrl = page.url()
      session.currentUrl = _currentUrl
      // Phase 5.8：与 playwright-session 保持一致，提供 screenshot（base64 PNG）供证据包使用
      let screenshot: string | undefined
      try {
        const buf = await page.screenshot({ type: "png" })
        screenshot = Buffer.from(buf).toString("base64")
      } catch {
        screenshot = undefined
      }
      return {
        url: _currentUrl,
        title,
        html,
        screenshot,
        statusCode: 200, // CDP 模式下不追踪 statusCode，默认 200
        headers: {},
      }
    },

    async click(selector) {
      await page.click(selector, { timeout: 10_000 })
      _currentUrl = page.url()
      session.currentUrl = _currentUrl
    },

    async fill(selector, value) {
      await page.fill(selector, value, { timeout: 10_000 })
    },

    async listInputs(): Promise<BrowserInputDescriptor[]> {
      const inputs = await page.evaluate<BrowserInputDescriptor[]>(() => {
        const selector = "input, textarea"
        const nodes = Array.from(document.querySelectorAll<HTMLElement>(selector))
        const result: BrowserInputDescriptor[] = []
        for (const el of nodes) {
          const rect = el.getBoundingClientRect()
          if (rect.width === 0 || rect.height === 0) continue
          const style = window.getComputedStyle(el)
          if (style.display === "none" || style.visibility === "hidden") continue
          const tagName = el.tagName.toLowerCase()
          const inputEl = el as HTMLInputElement
          if (inputEl.type === "hidden" || inputEl.type === "submit" || inputEl.type === "button") continue
          const id = el.id ?? ""
          const name = inputEl.name ?? ""
          const ariaLabel = el.getAttribute("aria-label") ?? ""
          const placeholder = inputEl.placeholder ?? ""
          let sel: string = tagName
          if (id) sel = `#${id}`
          else if (name) sel = `${tagName}[name="${name}"]`
          else if (ariaLabel) sel = `${tagName}[aria-label="${ariaLabel}"]`
          else if (placeholder) sel = `${tagName}[placeholder="${placeholder}"]`
          let label = placeholder || ariaLabel || name || id || tagName
          result.push({
            selector: sel,
            tag: tagName as "input" | "textarea",
            type: inputEl.type || "",
            name,
            id,
            placeholder,
            ariaLabel,
            value: inputEl.value ?? "",
            label,
          })
        }
        return result
      })
      return inputs
    },

    async listClickables(): Promise<BrowserClickableDescriptor[]> {
      const clickables = await page.evaluate<BrowserClickableDescriptor[]>(() => {
        const selector = "a, button, input[type=submit], input[type=button], [role=button], [onclick]"
        const nodes = Array.from(document.querySelectorAll<HTMLElement>(selector))
        const result: BrowserClickableDescriptor[] = []
        for (const el of nodes) {
          const rect = el.getBoundingClientRect()
          if (rect.width === 0 || rect.height === 0) continue
          const style = window.getComputedStyle(el)
          if (style.display === "none" || style.visibility === "hidden") continue
          if ((el as HTMLButtonElement).disabled) continue
          const tagName = el.tagName.toLowerCase()
          let tag: BrowserClickableDescriptor["tag"] = "other"
          if (tagName === "a") tag = "a"
          else if (tagName === "button") tag = "button"
          else if (tagName === "input") tag = "input"
          const id = el.id ?? ""
          const name = (el as HTMLInputElement).name ?? ""
          const ariaLabel = el.getAttribute("aria-label") ?? ""
          const role = el.getAttribute("role") ?? ""
          const href = tagName === "a" ? (el as HTMLAnchorElement).getAttribute("href") ?? "" : ""
          const type = tagName === "input" ? (el as HTMLInputElement).type.toLowerCase() : ""
          let sel: string = tagName
          if (id) sel = `#${id}`
          else if (name) sel = `${tagName}[name="${name}"]`
          else if (ariaLabel) sel = `${tagName}[aria-label="${ariaLabel}"]`
          else if (href && tag === "a") sel = `a[href="${href}"]`
          let label = (el.textContent ?? "").trim() || ariaLabel || el.getAttribute("title") || href || id || name || type || tagName
          result.push({
            selector: sel,
            tag,
            type,
            id,
            name,
            ariaLabel,
            href,
            role,
            label: label.slice(0, 120),
          })
        }
        return result
      })
      return clickables
    },

    async waitForSelector(selector, options) {
      await page.waitForSelector(selector, {
        timeout: options?.timeoutMs ?? 30_000,
      })
    },

    async screenshot(options?: ScreenshotOptions): Promise<string> {
      // P0 修复（2026-07-24）：支持 JPEG 压缩，解决多模态 API 图片过大导致 400 错误。
      const shotOpts: { type: "png" | "jpeg"; quality?: number } = {
        type: options?.type ?? "png",
      }
      if (shotOpts.type === "jpeg" && options?.quality !== undefined) {
        shotOpts.quality = options.quality
      }
      const buf = await page.screenshot(shotOpts)
      return Buffer.from(buf).toString("base64")
    },
  }

  // 8. 持续跟踪当前页面 URL（供 apps/web 周期 checkpoint 落库 LiveBrowserSession.lastUrl）
  //
  //    2026-09-11：此前只在 goto / click / getContent 这几个**API 调用**里更新 currentUrl。
  //    但动态浏览器的主要用法是用户在 VNC 画面里**自己点链接、跳转、开新标签**，
  //    这些操作一个都不会经过上述方法 → currentUrl 永远停在会话建立时的值，
  //    落库的 lastUrl 也就是错的，"恢复上次页面"会恢复到一个用户根本没停过的页面。
  //    因此必须监听真实导航事件。
  const trackPage = (p: Page): void => {
    p.on("framenavigated", (frame) => {
      // 只认主框架导航：iframe 内部的导航（广告位、嵌入式登录框）不是"用户所在的页面"
      if (frame !== p.mainFrame()) return
      const url = p.url()
      if (!isRestorableUrl(url)) return
      _currentUrl = url
      session.currentUrl = url
    })
    // 会话建立时页面可能已经有可恢复的 URL（例如 initialUrl 恢复之后），补一次
    if (isRestorableUrl(p.url())) {
      _currentUrl = p.url()
      session.currentUrl = _currentUrl
    }
  }
  for (const p of context.pages()) trackPage(p)
  context.on("page", (p) => trackPage(p))

  return session
}

/**
 * 从环境变量读取 VNC 配置
 */
export function getVncConfigFromEnv(): VncSessionDeps {
  return {
    cdpEndpoint: process.env.BROWSER_VNC_CDP_ENDPOINT ?? "http://localhost:9222",
    vncWsUrl: process.env.BROWSER_VNC_WS_URL ?? "ws://localhost:6080",
  }
}

// ═══════════════════════════════════════════════════════════════════════
// per-profile 容器 Session（2026-09-13 动态浏览器改造，对齐 creao.ai/browser-use 原理）
// ═══════════════════════════════════════════════════════════════════════
//
// 与 createVncBrowserSession（共享容器模式）的核心区别：
//   - 每个浏览器画像（BrowserProfile）连接**专属**容器（hermes-browser-<profileDbId>），
//     该容器由 browser-orchestrator 按需启停，持有独立 named volume；
//   - 登录态（Cookie/localStorage/IndexedDB/Service Worker）由 Chromium **原生持久化**
//     在专属 volume —— 因此本函数【绝不】调用：
//       · acquireSharedBrowserContainer（/session/acquire 会清空整个 user-data-dir！）
//       · Network.clearBrowserCookies / clearBrowserCache
//       · 任何 cookie 导出回写（exportStorageState 恒返回 undefined，
//         cookie-checkpoint 与 session-lifecycle 均已有优雅降级路径）
//   - close() 仅断开 CDP 连接；容器继续运行，由 orchestrator 空闲回收（默认 10 分钟），
//     期间用户"关闭面板立刻重开"秒级恢复（同 profile 幂等 start 直接复用）。
//
// ⚠️ 回归防线：本函数不得引用 VNC_CLEAR_SERVICE_URL / acquireSharedBrowserContainer /
//   releaseSharedBrowserContainer —— 误调 acquire 会摧毁画像的持久化登录态。

/** 一次性迁移用：storageState.origins 里的 localStorage 条目 */
export interface LocalStorageOrigin {
  origin: string
  localStorage: Array<{ name: string; value: string }>
}

export interface ProfileVncSessionDeps {
  /** 画像专属容器的 CDP 端点（http://hermes-browser-<profileDbId>:9222，由 orchestrator 返回） */
  cdpEndpoint: string
  /** noVNC 公网入口（沿用 BROWSER_VNC_WS_URL，如 wss://<域名>/vnc；server.js 按 token.tgt 定向） */
  vncWsUrl: string
  /** 会话 ID（由调用方注入） */
  sessionId?: string
  /** BrowserProfile 业务 ID（审计日志） */
  profileId?: string
  /**
   * 一次性迁移：旧 encryptedCookies 解密后的 cookie（仅该画像首个会话传入，
   * 注入后由 Chromium 原生持久化接管；此后应用层永不再读写 cookie）
   */
  cookies?: Array<{
    name: string
    value: string
    domain: string
    path: string
    expires?: number
    httpOnly?: boolean
    secure?: boolean
    sameSite?: "Strict" | "Lax" | "None"
  }>
  /**
   * 一次性迁移：storageState.origins 的 localStorage（旧三段式搬运只恢复 cookie，
   * localStorage 恰是 Google/YouTube 等站点登录态的依赖 —— 迁移时逐 origin 补齐）
   */
  localStorageOrigins?: LocalStorageOrigin[]
  /** 上次会话停留的页面 URL（仅接受 http/https，复用 isRestorableUrl） */
  initialUrl?: string
  /** 心跳续期回调（apps/web 注入 keepaliveProfileContainer；由 renewLease 转发） */
  keepalive?: () => Promise<void>
}

// ───────────────────────────────────────────────────────────────────────
// 僵死 page target 探针（2026-09-14「登出后创建会话超时 + 画面严重卡顿」修复）
// ───────────────────────────────────────────────────────────────────────
//
// 现象：登出后重开面板报 `browserType.connectOverCDP: Timeout 15000ms exceeded`。
// 取证：容器内 Chromium 的**浏览器级** CDP 毫秒级响应（/json/version 21ms、
//   /json/list 3ms），但 TikTok / YouTube 等重 SPA 的 page target 对
//   Page.enable / Runtime.enable **永不回复**。Playwright connectOverCDP 会对
//   每个既有 page target 依次发这两条命令，任一 target 不响应 → 整体 15s 超时；
//   同时僵死渲染器在单核容器里持续抢占 CPU → VNC 画面卡顿、延时严重。
//
// 对策：connectOverCDP 之前逐个探测 page target，把无响应者用**浏览器级**
//   Target.closeTarget 直接剔除（浏览器进程自身健康，可强制回收僵死渲染器），
//   随后再连接；连接失败时再剔除一次并重试一次。
// 全程 best-effort —— 探针自身任何失败都不得阻断会话建立。
//
// ⚠️ 依赖：Node 22 全局 WebSocket（agent-os 无 ws 依赖）。缺失时自动跳过探测。

/** 单个 page target 探针超时（健康目标毫秒级回复，超过即判定僵死） */
const CDP_TARGET_PROBE_TIMEOUT_MS = 3_000
/** 批量 closeTarget 的兜底超时 */
const CDP_TARGET_CLOSE_TIMEOUT_MS = 3_000
/** connectOverCDP 总尝试次数（首次 + 剔除僵死 target 后重试一次） */
const CDP_CONNECT_ATTEMPTS = 2

/** /json/list 返回的 target 描述（仅取用得到的字段） */
interface CdpTargetInfo {
  id?: string
  type?: string
  url?: string
  webSocketDebuggerUrl?: string
}

/** http(s)://host:port → ws(s)://host:port（保持 host/port 不变，供重写 target ws url 用） */
function cdpEndpointToWsBase(cdpEndpoint: string): string {
  const base = cdpEndpoint.replace(/\/+$/, "")
  if (base.startsWith("https://")) return `wss://${base.slice("https://".length)}`
  if (base.startsWith("http://")) return `ws://${base.slice("http://".length)}`
  return base
}

/**
 * 探测单个可附加 target 是否存活：建立 WS 后发 `Page.enable` + `Runtime.enable`
 * （两条都须回复——2026-11-06 生产事故：YouTube service_worker 响应 Page.enable
 * 但 Runtime.enable 阶段挂死，只查一条会漏判），全部按时回复才判定存活。
 * 超时/报错/关闭均判定僵死。
 */
function probeCdpTarget(wsUrl: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (typeof WebSocket === "undefined") return resolve(true) // 无法探测时不误杀
    let settled = false
    let socket: WebSocket | undefined
    const guard = setTimeout(() => finish(false), CDP_TARGET_PROBE_TIMEOUT_MS)
    function finish(alive: boolean): void {
      if (settled) return
      settled = true
      clearTimeout(guard)
      try {
        socket?.close()
      } catch {
        /* 忽略关闭错误 */
      }
      resolve(alive)
    }
    let pageAcked = false
    let runtimeAcked = false
    try {
      socket = new WebSocket(wsUrl)
    } catch {
      return finish(false)
    }
    socket.onopen = () => {
      try {
        socket?.send(JSON.stringify({ id: 1, method: "Page.enable", params: {} }))
        socket?.send(JSON.stringify({ id: 2, method: "Runtime.enable", params: {} }))
      } catch {
        finish(false)
      }
    }
    socket.onmessage = (ev) => {
      try {
        const data = JSON.parse(String(ev.data)) as { id?: number }
        if (data.id === 1) pageAcked = true
        if (data.id === 2) runtimeAcked = true
      } catch {
        /* 非 JSON 消息忽略 */
      }
      if (pageAcked && runtimeAcked) finish(true)
    }
    socket.onerror = () => finish(false)
    socket.onclose = () => finish(false)
  })
}

/** 通过浏览器级 CDP 关闭指定 target（best-effort，失败静默）。 */
function closeCdpTargets(browserWsUrl: string, targetIds: string[]): Promise<void> {
  return new Promise((resolve) => {
    if (targetIds.length === 0 || typeof WebSocket === "undefined") return resolve()
    let settled = false
    let socket: WebSocket | undefined
    let pending = targetIds.length
    const guard = setTimeout(() => finish(), CDP_TARGET_CLOSE_TIMEOUT_MS)
    function finish(): void {
      if (settled) return
      settled = true
      clearTimeout(guard)
      try {
        socket?.close()
      } catch {
        /* 忽略关闭错误 */
      }
      resolve()
    }
    try {
      socket = new WebSocket(browserWsUrl)
    } catch {
      return finish()
    }
    socket.onopen = () => {
      targetIds.forEach((targetId, idx) => {
        try {
          socket?.send(JSON.stringify({ id: idx + 1, method: "Target.closeTarget", params: { targetId } }))
        } catch {
          if (--pending <= 0) finish()
        }
      })
    }
    socket.onmessage = () => {
      if (--pending <= 0) finish()
    }
    socket.onerror = () => finish()
    socket.onclose = () => finish()
  })
}

/**
 * 需要探针/清空的可附加 target 类型。
 * 2026-11-06 起纳入 service_worker：Playwright connectOverCDP 的 autoAttach 会等待
 * 所有可附加 target 回复，运行中的 SW worker 无响应时整体挂满 15s（生产事故：
 * 两次点击全部超时，而 page target 探针全部通过——SW 是盲区）。
 */
const ATTACHABLE_TARGET_TYPES = new Set(["page", "service_worker"])

/**
 * 剔除容器内僵死的可附加 target（page + service_worker；best-effort，绝不抛错）。
 * 传 drainAll=true 时跳过探针直接清空全部可附加 target（重试路径用——探针通过的
 * 忙碌渲染器/worker 仍可能让 Playwright attach 挂死，per-profile 模式下清空页面
 * 是安全的：登录态在 volume 持久化，页面可重开，lastUrl 由 checkpoint 落库）。
 * 返回被剔除的 target 数量，仅用于日志与可观测性。
 */
async function pruneStalePageTargets(
  cdpEndpoint: string,
  sessionId: string | undefined,
  drainAll = false,
): Promise<number> {
  try {
    if (typeof WebSocket === "undefined") return 0
    const httpBase = cdpEndpoint.replace(/\/+$/, "")
    const listRes = await fetch(`${httpBase}/json/list`, { signal: AbortSignal.timeout(5_000) })
    if (!listRes.ok) return 0
    const targets = (await listRes.json()) as CdpTargetInfo[]
    if (!Array.isArray(targets)) return 0

    const wsBase = cdpEndpointToWsBase(cdpEndpoint)
    const attachable = targets.filter(
      (t): t is CdpTargetInfo & { id: string } =>
        typeof t.id === "string" && t.type !== undefined && ATTACHABLE_TARGET_TYPES.has(t.type),
    )
    if (attachable.length === 0) return 0

    let staleIds: string[]
    if (drainAll) {
      staleIds = attachable.map((t) => t.id)
      console.warn(
        `[profile-vnc-session] drain 模式：清空全部 ${staleIds.length} 个可附加 target` +
          ` (sessionId=${sessionId ?? "?"})`,
      )
    } else {
      const probed = await Promise.all(
        attachable.map(async (t) => {
          const raw = t.webSocketDebuggerUrl
          if (!raw) return { id: t.id, alive: true } // 无 debugger url 无从探测，不误杀
          const alive = await probeCdpTarget(raw.replace(/^wss?:\/\/[^/]+/, wsBase))
          return { id: t.id, alive }
        }),
      )
      staleIds = probed.filter((p) => !p.alive).map((p) => p.id)
      if (staleIds.length === 0) return 0
      console.warn(
        `[profile-vnc-session] 探针发现 ${staleIds.length}/${attachable.length} 个 target 无响应，开始剔除` +
          ` (sessionId=${sessionId ?? "?"}, targets=${staleIds.join(",")})`,
      )
    }

    const versionRes = await fetch(`${httpBase}/json/version`, { signal: AbortSignal.timeout(3_000) })
    if (!versionRes.ok) return 0
    const version = (await versionRes.json()) as { webSocketDebuggerUrl?: string }
    const rawBrowserWs = version.webSocketDebuggerUrl
    if (!rawBrowserWs) return 0

    await closeCdpTargets(rawBrowserWs.replace(/^wss?:\/\/[^/]+/, wsBase), staleIds)
    await new Promise((r) => setTimeout(r, 300)) // 给浏览器进程回收渲染器的时间
    console.warn(
      `[profile-vnc-session] 已剔除 target ${staleIds.length} 个 (sessionId=${sessionId ?? "?"})`,
    )
    return staleIds.length
  } catch (err) {
    console.warn("[profile-vnc-session] 僵死 target 探针失败（忽略，继续建立会话）:", err)
    return 0
  }
}

/**
 * 连接容器内 Chromium：先剔除僵死 target（page + service_worker），再 connectOverCDP；
 * 失败时以 drain 模式清空全部可附加 target 后重试一次（总尝试次数 CDP_CONNECT_ATTEMPTS）。
 * drain 依据（2026-11-06 生产取证）：探针通过的忙碌渲染器/运行中 service_worker 仍可能
 * 让 Playwright autoAttach 挂死——「附加阶段等待所有 target 回复」没有部分成功语义，
 * 必须清场后重连。per-profile 容器清场安全（登录态 volume 持久化，页面可重开）。
 */
async function connectContainerChromium(cdpEndpoint: string, sessionId: string | undefined): Promise<Browser> {
  // 出站代理守卫：画像容器端点主机精确追加进 NO_PROXY（同 ensureHostBypassesProxy
  // 注释 —— HTTP_PROXY 注入环境下 hermes-browser-<id> 会被代理 → 503）
  ensureHostBypassesProxy(cdpEndpoint)
  await pruneStalePageTargets(cdpEndpoint, sessionId)
  let lastErr: unknown
  for (let attempt = 1; attempt <= CDP_CONNECT_ATTEMPTS; attempt += 1) {
    try {
      return await chromium.connectOverCDP(cdpEndpoint, { timeout: 15_000 })
    } catch (err) {
      lastErr = err
      if (attempt < CDP_CONNECT_ATTEMPTS) {
        console.warn(
          `[profile-vnc-session] connectOverCDP 第 ${attempt} 次失败，drain 全部可附加 target 后重试` +
            ` (sessionId=${sessionId ?? "?"}):`,
          err,
        )
        await pruneStalePageTargets(cdpEndpoint, sessionId, true)
      }
    }
  }
  throw lastErr
}

/**
 * 创建 per-profile VNC BrowserSession —— 连接画像专属容器内的 Chromium。
 *
 * 用户故事（creao 原理）：
 *   用户在浏览器里直接登录 → 凭据只发往网站，agent 看不到；
 *   登录态保存在该画像的专属 volume → 重开秒级恢复；
 *   删除画像 = orchestrator 删除容器+卷 → 登录信息彻底移除。
 */
export async function createProfileVncBrowserSession(deps: ProfileVncSessionDeps): Promise<BrowserSession> {
  const { cdpEndpoint, vncWsUrl, sessionId } = deps

  // 1. 通过 CDP 连接画像专属容器内的 Chromium。
  //    先探针剔除僵死 page target（TikTok/YouTube 等重 SPA 渲染器僵死时，
  //    connectOverCDP 会因等待永不回复的 Page.enable 而 15s 超时）再连接；
  //    连接失败时再剔除一次并重试一次 —— 详见上方「僵死 page target 探针」。
  const browser: Browser = await connectContainerChromium(cdpEndpoint, sessionId)

  const contexts = browser.contexts()
  const context: BrowserContext = contexts[0] ?? (await browser.newContext())
  const pages = context.pages()
  const page: Page = pages[0] ?? (await context.newPage())

  // 2. 一次性迁移：注入旧 cookie + localStorage（仅首个会话；此后原生持久化接管）
  //    ⚠️ 与旧模式不同：这里【不】清空共享状态 —— 容器 volume 本来就只属于这个画像。
  if (deps.cookies && deps.cookies.length > 0) {
    try {
      await context.addCookies(
        deps.cookies.map((c) => ({
          name: c.name,
          value: c.value,
          domain: c.domain,
          path: c.path,
          expires: c.expires,
          httpOnly: c.httpOnly,
          secure: c.secure,
          sameSite: c.sameSite,
        })),
      )
      console.log(
        `[profile-vnc-session] 一次性迁移：已注入旧 cookie ${deps.cookies.length} 条 (sessionId=${sessionId ?? "?"}, profileId=${deps.profileId ?? "?"})`,
      )
    } catch (err) {
      console.warn("[profile-vnc-session] 旧 cookie 注入失败（best-effort，用户重新登录即可）:", err)
    }
  }

  if (deps.localStorageOrigins && deps.localStorageOrigins.length > 0) {
    for (const origin of deps.localStorageOrigins) {
      if (!origin?.origin || !Array.isArray(origin.localStorage) || origin.localStorage.length === 0) continue
      try {
        await page.goto(origin.origin, { timeout: 15_000, waitUntil: "domcontentloaded" }).catch(() => {})
        await page.evaluate((entries: Array<{ name: string; value: string }>) => {
          for (const { name, value } of entries) {
            try {
              window.localStorage.setItem(name, value)
            } catch {
              /* 单条失败不影响其余（可能是 quota/保留字） */
            }
          }
        }, origin.localStorage)
        console.log(
          `[profile-vnc-session] 一次性迁移：已注入 localStorage origin=${origin.origin} ${origin.localStorage.length} 条 (sessionId=${sessionId ?? "?"})`,
        )
      } catch (err) {
        console.warn(`[profile-vnc-session] localStorage 注入失败 origin=${origin.origin}（best-effort）:`, err)
      }
    }
  }

  // 3. 恢复上次停留的页面（同旧模式：仅 http/https；无值则停在容器起始页）
  //    2026-11-06 改为后台恢复（不阻塞会话建立）：lastUrl 常是境外站点，代理节点
  //    故障时 page.goto 会挂满整个超时（生产实测 "恢复上次页面失败: Timeout 20000ms
  //    exceeded"，这 20s 直接叠加在「打开动态浏览器」的响应时间上）。后台导航完成
  //    后由 trackPage 的 framenavigated 监听同步 currentUrl / lastUrl。
  if (isRestorableUrl(deps.initialUrl)) {
    const restoreUrl = deps.initialUrl
    void page
      .goto(restoreUrl, { timeout: 12_000, waitUntil: "domcontentloaded" })
      .then(() => {
        console.log(
          `[profile-vnc-session] 后台恢复上次页面成功: ${restoreUrl} (sessionId=${sessionId ?? "?"}, profileId=${deps.profileId ?? "?"})`,
        )
      })
      .catch((err: unknown) => {
        console.warn(
          `[profile-vnc-session] 后台恢复上次页面失败（保留当前页，不影响会话）: ${restoreUrl} (sessionId=${sessionId ?? "?"})`,
          err,
        )
      })
  }

  // 4. 跟踪当前 URL（供 lastUrl 落库 → "重开恢复上次页面"）
  //    注意：trackPage 闭包引用 session，必须在 session 定义之后才调用
  let _currentUrl: string = page.url()
  const trackPage = (p: Page): void => {
    p.on("framenavigated", (frame) => {
      if (frame !== p.mainFrame()) return
      const url = p.url()
      if (!isRestorableUrl(url)) return
      _currentUrl = url
      session.currentUrl = url
    })
    if (isRestorableUrl(p.url())) {
      _currentUrl = p.url()
      session.currentUrl = _currentUrl
    }
  }

  const session: BrowserSession = {
    sessionId: sessionId ?? "",
    currentUrl: _currentUrl,
    liveViewerUrl: vncWsUrl,
    viewerWsUrl: vncWsUrl,
    cdpEndpoint,

    async close() {
      // 仅断开 CDP 连接：容器继续运行（orchestrator 空闲回收），volume 登录态无损。
      // 无 storageState 导出 —— 登录态已由 Chromium 原生持久化，应用层不再搬运 cookie。
      try {
        await browser.close()
      } catch {
        // 忽略关闭错误
      }
      return {}
    },

    async exportStorageState(): Promise<string | undefined> {
      // 恒 undefined：per-profile 模式下应用层不导出登录态（creao 隐私原则——
      // 应用只存画像引用，绝不存储会话 cookie）。cookie-checkpoint /
      // session-lifecycle 对 undefined 均有优雅降级（连续失败自停 / 跳过回写）。
      return undefined
    },

    async renewLease() {
      // 心跳续期：转发到 orchestrator keepalive（由 apps/web 的 heartbeat 路由每 15s 调用）
      await deps.keepalive?.()
    },

    async goto(url, options) {
      await page.goto(url, {
        timeout: options?.timeoutMs ?? 30_000,
        waitUntil: options?.waitUntil ?? "domcontentloaded",
      })
      _currentUrl = page.url()
      session.currentUrl = _currentUrl
    },

    async getContent() {
      const html = await page.content()
      const title = await page.title()
      _currentUrl = page.url()
      session.currentUrl = _currentUrl
      let screenshot: string | undefined
      try {
        const buf = await page.screenshot({ type: "png" })
        screenshot = Buffer.from(buf).toString("base64")
      } catch {
        screenshot = undefined
      }
      return {
        url: _currentUrl,
        title,
        html,
        screenshot,
        statusCode: 200,
        headers: {},
      }
    },

    async click(selector) {
      await page.click(selector, { timeout: 10_000 })
      _currentUrl = page.url()
      session.currentUrl = _currentUrl
    },

    async fill(selector, value) {
      await page.fill(selector, value, { timeout: 10_000 })
    },

    async listInputs(): Promise<BrowserInputDescriptor[]> {
      const inputs = await page.evaluate<BrowserInputDescriptor[]>(() => {
        const selector = "input, textarea"
        const nodes = Array.from(document.querySelectorAll<HTMLElement>(selector))
        const result: BrowserInputDescriptor[] = []
        for (const el of nodes) {
          const rect = el.getBoundingClientRect()
          if (rect.width === 0 || rect.height === 0) continue
          const style = window.getComputedStyle(el)
          if (style.display === "none" || style.visibility === "hidden") continue
          const tagName = el.tagName.toLowerCase()
          const inputEl = el as HTMLInputElement
          if (inputEl.type === "hidden" || inputEl.type === "submit" || inputEl.type === "button") continue
          const id = el.id ?? ""
          const name = inputEl.name ?? ""
          const ariaLabel = el.getAttribute("aria-label") ?? ""
          const placeholder = inputEl.placeholder ?? ""
          let sel: string = tagName
          if (id) sel = `#${id}`
          else if (name) sel = `${tagName}[name="${name}"]`
          else if (ariaLabel) sel = `${tagName}[aria-label="${ariaLabel}"]`
          else if (placeholder) sel = `${tagName}[placeholder="${placeholder}"]`
          let label = placeholder || ariaLabel || name || id || tagName
          result.push({
            selector: sel,
            tag: tagName as "input" | "textarea",
            type: inputEl.type || "",
            name,
            id,
            placeholder,
            ariaLabel,
            value: inputEl.value ?? "",
            label,
          })
        }
        return result
      })
      return inputs
    },

    async listClickables(): Promise<BrowserClickableDescriptor[]> {
      const clickables = await page.evaluate<BrowserClickableDescriptor[]>(() => {
        const selector = "a, button, input[type=submit], input[type=button], [role=button], [onclick]"
        const nodes = Array.from(document.querySelectorAll<HTMLElement>(selector))
        const result: BrowserClickableDescriptor[] = []
        for (const el of nodes) {
          const rect = el.getBoundingClientRect()
          if (rect.width === 0 || rect.height === 0) continue
          const style = window.getComputedStyle(el)
          if (style.display === "none" || style.visibility === "hidden") continue
          if ((el as HTMLButtonElement).disabled) continue
          const tagName = el.tagName.toLowerCase()
          let tag: BrowserClickableDescriptor["tag"] = "other"
          if (tagName === "a") tag = "a"
          else if (tagName === "button") tag = "button"
          else if (tagName === "input") tag = "input"
          const id = el.id ?? ""
          const name = (el as HTMLInputElement).name ?? ""
          const ariaLabel = el.getAttribute("aria-label") ?? ""
          const role = el.getAttribute("role") ?? ""
          const href = tagName === "a" ? (el as HTMLAnchorElement).getAttribute("href") ?? "" : ""
          const type = tagName === "input" ? (el as HTMLInputElement).type.toLowerCase() : ""
          let sel: string = tagName
          if (id) sel = `#${id}`
          else if (name) sel = `${tagName}[name="${name}"]`
          else if (ariaLabel) sel = `${tagName}[aria-label="${ariaLabel}"]`
          else if (href && tag === "a") sel = `a[href="${href}"]`
          let label = el.textContent ?? ""
          label = label.trim() || ariaLabel || el.getAttribute("title") || href || id || name || type || tagName
          result.push({
            selector: sel,
            tag,
            type,
            id,
            name,
            ariaLabel,
            href,
            role,
            label: label.slice(0, 120),
          })
        }
        return result
      })
      return clickables
    },

    async waitForSelector(selector, options) {
      await page.waitForSelector(selector, {
        timeout: options?.timeoutMs ?? 30_000,
      })
    },

    async screenshot(options?: ScreenshotOptions): Promise<string> {
      const shotOpts: { type: "png" | "jpeg"; quality?: number } = {
        type: options?.type ?? "png",
      }
      if (shotOpts.type === "jpeg" && options?.quality !== undefined) {
        shotOpts.quality = options.quality
      }
      const buf = await page.screenshot(shotOpts)
      return Buffer.from(buf).toString("base64")
    },
  }

  for (const p of context.pages()) trackPage(p)
  context.on("page", (p) => trackPage(p))

  return session
}

/**
 * 探测 VNC 容器是否在线（CDP 端口可访问）
 *
 * 用于 auto 模式：先探测 VNC，失败则降级到 img 轮询
 */
export async function isVncContainerHealthy(cdpEndpoint: string): Promise<boolean> {
  try {
    const url = `${cdpEndpoint}/json/version`
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 3000)
    const res = await fetch(url, { signal: controller.signal })
    clearTimeout(timeout)
    return res.ok
  } catch {
    return false
  }
}
