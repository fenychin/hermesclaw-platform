/**
 * BrowserFetch — 深度研究信息源的动态浏览器抓取通道
 *
 * 背景（2026-09-02 实测）：Reddit 对数据中心出口 IP 做 /search.json 端点级封锁
 * （真实 Chromium + Chrome UA + 预热 Cookie 访问 search.json 仍 403，同一 IP
 * 访问 www 首页却 200），curl / node fetch 通道还叠加 TLS 指纹识别必被 403。
 * 结论：必须走真实 Chromium 网络栈，且出口 IP 本身需信誉良好（VPN 节点需真正生效）。
 *
 * 实现要点：
 * - 双单例 headless Chromium：proxy 模式（launch 带占位代理）+ direct 模式（不带
 *   proxy 真直连）。Playwright 要求 Chromium 在 launch 时声明 proxy，per-context
 *   代理才能生效（官方文档："browser needs to be launched with the global proxy
 *   for this option to work"），因此不能复用 agent-os 的 createPlaywrightBrowser
 *   （不带 proxy）；反之，带占位代理的实例也无法通过 context 级 proxy: undefined
 *   还原直连（占位代理不会被覆盖，直连尝试必得 ERR_PROXY_CONNECTION_FAILED）。
 * - context 层复用 createPlaywrightSession：stealth init script（webdriver 移除、
 *   chrome.runtime/plugins/languages 伪造）+ goto 重试 + 结构化内容/状态码。
 * - 代理候选链与 github-connector.fetchWithCurlExe 一致：
 *   OUTBOUND_PROXY → 直连，逐个尝试。不读取 Windows 注册表系统代理——
 *   那是本机 VPN 的泄漏源；出站代理统一由 OUTBOUND_PROXY 显式配置
 *   （阿里云服务器 = 宿主机 VPN，与动态浏览器 BROWSER_PROXY 同源）。
 *
 * 使用方：
 * - social-media-fetcher.fetchReddit（curl 403 兜底）
 * - multi-search-engine.fetchPageContent（curl 失败兜底，正文抓取质量补强）
 *
 * 三域归属：OpenClaw Execution Runtime（仅通道能力，不含业务逻辑）
 */

import { logger } from "@/lib/logger"

type AdapterModule = Awaited<ReturnType<typeof loadAdapterModule>>
type PlaywrightBrowserHandle = Awaited<ReturnType<AdapterModule["createPlaywrightBrowser"]>>

async function loadAdapterModule() {
  const [adapter, browserModule] = await Promise.all([
    import("@orrix/agent-os/adapter"),
    import("@orrix/agent-os/adapter/browser"),
  ])
  return { ...adapter, checkSsrf: browserModule.checkSsrf }
}

const BROWSER_FETCH_TIMEOUT_MS = 45_000

/** 真实 Chrome UA（headless Chromium 默认 UA 带 HeadlessChrome 字样，会被反爬秒识别） */
const BROWSER_FETCH_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

/**
 * 浏览器通道是否启用：
 * - vitest 单测环境禁用（测试不拉起 Chromium）
 * - RESEARCH_BROWSER_FETCH=off 显式关闭
 */
export function isBrowserFetchAvailable(): boolean {
  if (process.env.VITEST) return false
  if ((process.env.RESEARCH_BROWSER_FETCH ?? "").toLowerCase() === "off") return false
  return true
}

// ─── 单例浏览器（懒启动 + 崩溃自动重建） ───────────────────────────────

// 双单例：proxy 模式（launch 带占位代理，支撑 per-context 代理）与
// direct 模式（完全不带 proxy，真直连）各持一个 Chromium 实例
type BrowserMode = "proxy" | "direct"

let proxyBrowserPromise: Promise<PlaywrightBrowserHandle> | null = null
let directBrowserPromise: Promise<PlaywrightBrowserHandle> | null = null

async function allocateDebugPort(): Promise<number> {
  const net = await import("node:net")
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      const port = typeof address === "object" && address ? address.port : 0
      server.close(() => {
        if (port > 0) resolve(port)
        else reject(new Error("无法分配本地调试端口"))
      })
    })
  })
}

async function launchSingletonBrowser(mode: BrowserMode): Promise<PlaywrightBrowserHandle> {
  const { chromium } = await import("playwright")
  const port = await allocateDebugPort()
  // web 侧 playwright(1.62) 与 agent-os 依赖的 playwright-core(1.61) 类型身份不同，
  // 运行时结构兼容，边界处 cast（同 execute-search-task.ts 的 LocalPlaywrightBrowserHandle 模式）
  const browser = (await chromium.launch({
    headless: true,
    // 占位代理：仅为启用 Chromium per-context 代理能力，实际代理由 session 注入。
    // direct 模式必须完全不带 proxy 启动（见文件头说明）
    ...(mode === "proxy" ? { proxy: { server: "http://per-context" } } : {}),
    args: [
      `--remote-debugging-port=${port}`,
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-gpu",
      "--disable-blink-features=AutomationControlled",
      "--disable-infobars",
      "--window-size=1920,1080",
      "--disable-background-networking",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-component-update",
      "--disable-extensions",
      "--disable-default-apps",
    ],
  })) as unknown as PlaywrightBrowserHandle["browser"]
  browser.on("disconnected", () => {
    if (mode === "proxy") proxyBrowserPromise = null
    else directBrowserPromise = null
    logger.warn(`[BrowserFetch] Chromium(${mode}) 实例断开，单例已重置（下次调用自动重建）`)
  })
  // 启动后健康检查（对齐 agent-os createPlaywrightBrowser 的防呆模式）
  const testContext = await browser.newContext()
  const testPage = await testContext.newPage()
  await testPage.goto("about:blank", { timeout: 5000 })
  await testPage.close()
  await testContext.close()
  logger.info(`[BrowserFetch] 单例 Chromium(${mode}) 已启动（headless）`)
  return { browser, port, cdpHttpEndpoint: `http://127.0.0.1:${port}/json/version` }
}

function getBrowserHandle(mode: BrowserMode): Promise<PlaywrightBrowserHandle> {
  const existing = mode === "proxy" ? proxyBrowserPromise : directBrowserPromise
  if (existing) return existing
  const created = launchSingletonBrowser(mode).catch((err) => {
    if (mode === "proxy") proxyBrowserPromise = null
    else directBrowserPromise = null
    throw err
  })
  if (mode === "proxy") proxyBrowserPromise = created
  else directBrowserPromise = created
  return created
}

// ─── 代理候选链（与 github-connector 同优先级） ────────────────────────

interface ProxyCandidate {
  label: string
  proxyUrl?: string
}

let proxyCandidatesCache: ProxyCandidate[] | null = null

async function resolveProxyCandidates(): Promise<ProxyCandidate[]> {
  if (proxyCandidatesCache) return proxyCandidatesCache
  const candidates: ProxyCandidate[] = []

  const envProxy = process.env.OUTBOUND_PROXY?.trim()
  if (envProxy) candidates.push({ label: `env:${envProxy}`, proxyUrl: envProxy })

  // 不读取 Windows 注册表系统代理：那是本机 VPN 的泄漏源（黑洞节点污染候选链）。
  // 出站代理统一由 OUTBOUND_PROXY 显式配置（阿里云服务器 = 宿主机 VPN）。

  // direct 候选：不带 proxyUrl，由无代理 direct 单例承载（真直连）
  candidates.push({ label: "direct" })
  proxyCandidatesCache = candidates
  return candidates
}

// ─── 主通道 ───────────────────────────────────────────────────────────

export interface BrowserFetchResult {
  ok: boolean
  /** 最终 HTTP 状态码（0 = 未知/通道失败） */
  status: number
  /** 页面 HTML / JSON 文本 */
  text: string
  /** 最终 URL（重定向后） */
  finalUrl?: string
  /** 命中的代理标签（诊断用） */
  via: string
  /** 全部候选失败时的聚合错误 */
  error?: string
}

/**
 * 用动态浏览器（真实 Chromium 网络栈）抓取 URL。
 * 按代理候选链逐个尝试（每次独立 BrowserContext，互不污染），首个成功即返回。
 */
export async function browserFetchText(
  url: string,
  opts: { timeoutMs?: number } = {},
): Promise<BrowserFetchResult> {
  const adapter = await loadAdapterModule()
  const ssrf = adapter.checkSsrf(url)
  if (!ssrf.ok) {
    return { ok: false, status: 0, text: "", via: "none", error: `SSRF 拦截: ${ssrf.reason ?? "unknown"}` }
  }

  const timeoutMs = opts.timeoutMs ?? BROWSER_FETCH_TIMEOUT_MS
  const candidates = await resolveProxyCandidates()
  const errors: string[] = []

  for (const candidate of candidates) {
    try {
      const handle = await getBrowserHandle(candidate.proxyUrl ? "proxy" : "direct")
      const session = await adapter.createPlaywrightSession({
        browser: handle.browser,
        profile: {
          sessionId: `browser-fetch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          isolated: true,
          javaScriptEnabled: true,
          allowedCookieDomains: [],
          userAgent: BROWSER_FETCH_USER_AGENT,
        },
        proxyUrl: candidate.proxyUrl,
      })
      try {
        await session.goto(url, { timeoutMs })
        const content = await session.getContent()
        const status = content.statusCode ?? 0
        // 403/429 = 反爬拦截（如 Reddit 的 IP 信誉封锁），换下一个代理候选再试
        if ((status === 403 || status === 429) && candidate !== candidates[candidates.length - 1]) {
          errors.push(`${candidate.label}: status=${status} 反爬拦截`)
          logger.warn("[BrowserFetch] 响应被反爬拦截，换下一个代理", {
            url: url.slice(0, 80),
            via: candidate.label,
            status,
          })
          continue
        }
        logger.info("[BrowserFetch] 抓取完成", {
          url: url.slice(0, 100),
          via: candidate.label,
          status,
          bytes: content.html.length,
        })
        return {
          ok: status >= 200 && status < 400 && content.html.length > 0,
          status,
          text: content.html,
          finalUrl: content.url,
          via: candidate.label,
        }
      } finally {
        await session.close().catch(() => {})
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      errors.push(`${candidate.label}: ${msg.slice(0, 160)}`)
      logger.warn("[BrowserFetch] 通道尝试失败，换下一个代理", {
        url: url.slice(0, 80),
        via: candidate.label,
        error: msg.slice(0, 200),
      })
    }
  }

  return { ok: false, status: 0, text: "", via: "none", error: errors.join(" | ") }
}

/**
 * 从浏览器渲染的 JSON 文本页中提取 JSON 字符串。
 * Chromium 会把 application/json 包进 <pre> 并转义 < > &，需还原后再解析。
 */
export function extractJsonFromBrowserHtml(html: string): string | null {
  const preMatch = html.match(/<pre[^>]*>([\s\S]*?)<\/pre>/i)
  const raw = (preMatch ? preMatch[1] : html).trim()
  if (!raw) return null
  const decoded = raw
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
  const start = decoded.indexOf("{")
  const end = decoded.lastIndexOf("}")
  if (start === -1 || end === -1 || end <= start) return null
  return decoded.slice(start, end + 1)
}
