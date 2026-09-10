/**
 * Playwright BrowserSession — 真实浏览器会话实现
 *
 * Phase 2.1: 替代 Stub Session，提供完整的浏览器操作能力。
 * 基于 playwright-core（已安装），支持 L1/L2 引擎的 goto/getContent/click/fill/waitForSelector。
 *
 * 三域原则：OpenClaw Execution Runtime
 * - 仅封装浏览器操作，不包含行业逻辑
 * - 通过 BrowserSessionProfile 配置隔离/userAgent
 * - proxyUrl 由 BrowserRuntime 通过 session.proxyUrl 运行时注入
 */

import type { Browser, Response } from "playwright-core"
import { chromium } from "playwright-core"
import type { BrowserSessionProfile } from "../../event-contracts"
import type {
  BrowserSession,
  BrowserPageContent,
  BrowserInputDescriptor,
  BrowserClickableDescriptor,
  ScreenshotOptions,
} from "./types"

export interface PlaywrightSessionDeps {
  /** 浏览器实例（由上层管理生命周期） */
  browser: Browser
  /** 会话配置 */
  profile: BrowserSessionProfile & {
    /**
     * 已解密的 Playwright Cookie 数组（来自 BrowserProfile.encryptedCookies，
     * 由 apps/web 层解密后注入；保持纯逻辑层零依赖）。
     * 若提供，会在 BrowserContext 创建后调 `context.addCookies`。
     */
    decryptedCookies?: Array<{
      name: string
      value: string
      domain: string
      path: string
      expires?: number
      httpOnly?: boolean
      secure?: boolean
      sameSite?: "Strict" | "Lax" | "None"
    }>
  }
  /** 代理 URL（可选，由 ProxyRouter 运行时注入） */
  proxyUrl?: string
}

interface ResponseMeta {
  statusCode: number
  headers: Record<string, string>
}

/**
 * 创建真实 Playwright BrowserSession。
 *
 * 生命周期：
 * 1. 根据 profile 创建 BrowserContext（隔离/userAgent/代理）
 * 2. 创建 Page，注册 response 监听器捕获 HTTP 状态
 * 3. 返回 BrowserSession 接口
 * 4. close() 时销毁 Page + Context
 */
export async function createPlaywrightSession(deps: PlaywrightSessionDeps): Promise<BrowserSession> {
  const { browser, profile, proxyUrl } = deps

  // 1. 构建 BrowserContext 配置
  // Phase 5.8：增强 stealth —— 设置 locale/timezone/viewport/headers 绕过基础反自动化检测
  const contextOptions: Parameters<Browser["newContext"]>[0] = {
    javaScriptEnabled: profile.javaScriptEnabled ?? true,
    userAgent: profile.userAgent,
    proxy: proxyUrl ? { server: proxyUrl } : undefined,
    viewport: profile.viewport ?? { width: 1920, height: 1080 },
    locale: "en-US",
    timezoneId: "America/New_York",
    extraHTTPHeaders: {
      "Accept-Language": "en-US,en;q=0.9",
    },
  }

  // 2. 创建 Context + Page
  const context = await browser.newContext(contextOptions)

  // Phase 5.8：stealth —— 注入 init script 抹除自动化指纹
  // YouTube/Google 等网站通过 navigator.webdriver / chrome runtime / permissions API 检测自动化浏览器
  await context.addInitScript(() => {
    // 1. 删除 navigator.webdriver 标志
    Object.defineProperty(navigator, "webdriver", { get: () => undefined })
    // 2. 伪造 window.chrome runtime（headless chromium 缺失此对象）
    // @ts-expect-error — window.chrome 在非 chrome 环境不存在，强制注入
    window.chrome = { runtime: {} }
    // 3. 伪造 permissions API（headless 默认 notification permission 为 "denied"，真实浏览器为 "prompt"）
    const originalQuery = window.navigator.permissions?.query
    if (originalQuery) {
      window.navigator.permissions.query = (parameters: PermissionDescriptor) =>
        parameters.name === "notifications"
          ? Promise.resolve({ state: "prompt" } as PermissionStatus)
          : originalQuery(parameters)
    }
    // 4. 伪造 plugins（headless 默认为空数组，真实浏览器有插件）
    Object.defineProperty(navigator, "plugins", {
      get: () => [
        { name: "Chrome PDF Plugin" },
        { name: "Chrome PDF Viewer" },
        { name: "Native Client" },
      ],
    })
    // 5. 伪造 languages（headless 默认只有 ["en-US"]，真实浏览器有多个）
    Object.defineProperty(navigator, "languages", {
      get: () => ["en-US", "en"],
    })
  })
  const page = await context.newPage()

  // Phase 5.5 修复：page 默认 about:blank → screenshot 纯白（用户看到"白屏/闪屏"误以为浏览器不可用）
  // 加载一个友好占位 HTML，让 panel 截图非空白；不影响后续 navigate 真实 URL
  // 修复（2026-08-04）：waitUntil 从 domcontentloaded 改为 load，确保字体渲染完成后再截图
  //   之前 domcontentloaded 只等 DOM 解析，headless Chromium 字体渲染延迟导致文字未绘制就截图
  //   用户看到灰白背景但无文字，误以为"白屏无法使用"
  await page
    .setContent(
      `<!DOCTYPE html><html><head><meta charset="utf-8"><title>实时浏览器 已就绪</title>` +
        `<style>body{font-family:system-ui,sans-serif;padding:48px;background:#f6f6f6;color:#222;text-align:center}` +
        `h1{font-weight:600;margin:0 0 12px;font-size:20px}` +
        `p{margin:0;color:#666;font-size:14px}</style></head>` +
        `<body><h1>🌐 实时浏览器已就绪</h1>` +
        `<p>请在对话框输入目标网址，或等待 AI 工具驱动浏览器。</p></body></html>`,
      { waitUntil: "load" },
    )
    .catch(() => {
      // setContent 失败 best-effort（不影响 session 创建）
    })

  // 修复（2026-08-04）：headless Chromium 字体渲染延迟，setContent 完成后文字可能尚未绘制
  // 等待 300ms 让浏览器完成布局和绘制，避免截图时文字缺失（用户看到灰白背景无文字的"白屏"）
  await page.waitForTimeout(300).catch(() => {})

  // 2.5 注入已解密的 Cookie（实现登录态复用；解密由 apps/web 层负责）
  if (profile.decryptedCookies && profile.decryptedCookies.length > 0) {
    await context.addCookies(profile.decryptedCookies)
  }

  // 3. 注册 response 监听器，捕获最后一次导航的 HTTP 状态
  let lastResponseMeta: ResponseMeta | null = null
  page.on("response", (response: Response) => {
    if (response.request().resourceType() === "document") {
      lastResponseMeta = {
        statusCode: response.status(),
        headers: response.headers(),
      }
    }
  })

  // 4. 构建 BrowserSession 接口
  // 跟踪浏览器/Page 是否已关闭（避免在已关闭的 page 上调用方法报 "Target closed"）
  let pageClosed = false
  page.on("close", () => {
    pageClosed = true
  })
  // 监听 context 关闭（context.close 会让 page 也失效）
  context.on("close", () => {
    pageClosed = true
  })

  // 浏览器断开连接时也标记 page 为已关闭
  browser.on("disconnected", () => {
    pageClosed = true
  })

  /**
   * 导出登录态（内部实现）。必须在 context.close() 之前调用。
   * 2026-09-10：抽出为内部函数，供 close() 与 exportStorageState() 共用。
   */
  async function exportStorageStateInternal(): Promise<string | undefined> {
    try {
      const state = await context.storageState()
      return JSON.stringify(state)
    } catch {
      // storageState 导出失败不应阻塞关闭/checkpoint
      return undefined
    }
  }

  const session: BrowserSession = {
    sessionId: profile.sessionId,
    currentUrl: undefined,
    proxyUrl,

    async goto(url, options) {
      // 检测 page 是否已关闭，避免调用 page.goto 报 "Target closed"
      if (pageClosed || page.isClosed()) {
        pageClosed = true
        throw new Error(
          "浏览器会话已关闭（Page/Context/Browser 已销毁）。请重新打开动态浏览器。",
        )
      }
      lastResponseMeta = null
      // 修复（2026-08-04 v3）：超时从 30s 延长到 60s
      //   原因：国内服务器访问国外网站（example.com / apple.com）网络延迟大，
      //   30s 不够。60s 给足够的缓冲，配合 domcontentloaded（不等所有资源）通常 5-15s 完成。
      const timeout = options?.timeoutMs ?? 60_000
      // 修复（2026-08-04 v3）：waitUntil 改回 "domcontentloaded"
      //   v2 改为 "load" 导致国外网站（带 Google Analytics 等被墙资源）永远等不到 load 事件，
      //   30s 超时后 navigate 失败 → 只能打开 baidu.com（国内网站资源加载快）。
      //   "domcontentloaded" 只等 DOM 解析完成，不等第三方资源，更适合国内服务器访问国外网站。
      //   ERR_ABORTED 问题由下方的重试逻辑处理（已有）。
      const waitUntil = options?.waitUntil ?? "domcontentloaded"
      try {
        await page.goto(url, { timeout, waitUntil })
        session.currentUrl = page.url()
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err)
        // 检测 page 失效错误，标记 pageClosed 防止后续调用继续报错
        if (
          errMsg.includes("Target page, context or browser has been closed") ||
          errMsg.includes("Target closed") ||
          errMsg.includes("Connection closed") ||
          errMsg.includes("Browser has been closed") ||
          errMsg.includes("Page has been closed")
        ) {
          pageClosed = true
          throw new Error(
            `浏览器会话在导航过程中被关闭。请重新打开动态浏览器。原始错误: ${errMsg}`,
          )
        }
        // 修复（2026-08-04 v3）：扩展重试策略
        //   - ERR_ABORTED：重定向/安全策略中止，重试通常成功
        //   - ERR_TIMED_OUT：网络慢导致超时，重试可能成功（用更短 waitUntil）
        //   - ERR_CONNECTION_RESET：连接被重置，重试可能成功
        //   重试时改用 "domcontentloaded"（更快），不等所有资源
        const shouldRetry =
          errMsg.includes("ERR_ABORTED") ||
          errMsg.includes("ERR_TIMED_OUT") ||
          errMsg.includes("ERR_CONNECTION_RESET") ||
          errMsg.includes("net::ERR_NETWORK_CHANGED")
        if (shouldRetry) {
          try {
            // 重试：缩短超时到 30s，waitUntil 用 domcontentloaded（更快）
            await page.goto(url, { timeout: Math.min(timeout, 30_000), waitUntil: "domcontentloaded" })
            session.currentUrl = page.url()
            return
          } catch (retryErr) {
            // 重试仍失败：原样抛出（让 AI 工具拿到明确错误）
            throw retryErr
          }
        }
        // 其他错误（如 timeout）原样抛出
        throw err
      }
    },

    async getContent(): Promise<BrowserPageContent> {
      // page 已关闭：返回错误占位内容，不抛错（让 AI 工具链路能拿到结构化错误）
      if (pageClosed || page.isClosed()) {
        pageClosed = true
        return {
          url: "about:blank",
          title: "浏览器会话已关闭",
          html: "<html><body><h1>浏览器会话已关闭</h1><p>请重新打开动态浏览器</p></body></html>",
          screenshot: undefined,
          statusCode: 500,
          headers: {},
        }
      }
      const url = page.url()
      const title = await page.title()
      const html = await page.content()
      // Phase 1 改造点 C3：填充 screenshot（base64 PNG），供 viewer 帧 / 证据包使用
      // 不抛错：截图失败不应阻塞内容抓取
      // 注：playwright-core 的 PageScreenshotOptions 不支持 encoding（仅 playwright 支持），
      // 这里用 Buffer 路径转 base64，保持与上游 API 兼容
      let screenshot: string | undefined
      try {
        const buf = await page.screenshot({ type: "png" })
        screenshot = Buffer.from(buf).toString("base64")
      } catch {
        screenshot = undefined
      }

      return {
        url,
        title,
        html,
        screenshot,
        statusCode: lastResponseMeta?.statusCode ?? 200,
        headers: lastResponseMeta?.headers ?? {},
      }
    },

    async click(selector) {
      if (pageClosed || page.isClosed()) {
        throw new Error("浏览器会话已关闭，无法点击。请重新打开动态浏览器。")
      }
      await page.click(selector)
    },

    async fill(selector, value) {
      if (pageClosed || page.isClosed()) {
        throw new Error("浏览器会话已关闭，无法输入。请重新打开动态浏览器。")
      }
      await page.fill(selector, value)
    },

    // Phase 5.8：扫描当前页面所有可见 input/textarea，返回结构化清单
    // 用 page.evaluate 在浏览器上下文执行 DOM 查询（含 shadow tree 不穿透；iframe 不穿透）
    async listInputs(): Promise<BrowserInputDescriptor[]> {
      if (pageClosed || page.isClosed()) {
        return []
      }
      const items = await page.evaluate<BrowserInputDescriptor[]>(() => {
        const nodes = Array.from(
          document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea"),
        )
        const result: BrowserInputDescriptor[] = []
        for (const el of nodes) {
          const tag = el.tagName.toLowerCase() as "input" | "textarea"
          // 过滤 hidden / submit / button / image / file / range / checkbox / radio
          if (tag === "input") {
            const t = (el as HTMLInputElement).type.toLowerCase()
            if (["hidden", "submit", "button", "image", "file", "range", "checkbox", "radio"].includes(t)) {
              continue
            }
          }
          // 过滤不可见元素
          const rect = el.getBoundingClientRect()
          if (rect.width === 0 || rect.height === 0) continue
          const style = window.getComputedStyle(el)
          if (style.display === "none" || style.visibility === "hidden") continue

          const inputEl = tag === "input" ? (el as HTMLInputElement) : null
          const type = inputEl ? inputEl.type.toLowerCase() : "textarea"
          const id = el.id ?? ""
          const name = (el as HTMLInputElement).name ?? ""
          const placeholder = (el as HTMLInputElement).placeholder ?? ""
          const ariaLabel = el.getAttribute("aria-label") ?? ""
          const value = (el as HTMLInputElement).value ?? ""
          // 推荐 selector：优先 #id > [name] > [aria-label] > [placeholder] > tag
          let selector: string = tag
          if (id) selector = `#${id}`
          else if (name) selector = `${tag}[name="${name}"]`
          else if (ariaLabel) selector = `${tag}[aria-label="${ariaLabel}"]`
          else if (placeholder) selector = `${tag}[placeholder="${placeholder}"]`
          // 用户可读 label：placeholder > aria-label > associated <label> > name > id > type
          let label = placeholder || ariaLabel || ""
          if (!label) {
            // 查找关联的 <label for=id>
            if (id) {
              const assoc = document.querySelector<HTMLLabelElement>(`label[for="${id}"]`)
              if (assoc && assoc.textContent) label = assoc.textContent.trim()
            }
          }
          if (!label) label = name || id || type
          result.push({
            selector,
            tag,
            type,
            name,
            id,
            placeholder,
            ariaLabel,
            value,
            label: label.slice(0, 120),
          })
        }
        return result
      })
      return items
    },

    // Phase 5.8：扫描当前页面所有可见可点击元素，返回结构化清单
    async listClickables(): Promise<BrowserClickableDescriptor[]> {
      if (pageClosed || page.isClosed()) {
        return []
      }
      const items = await page.evaluate<BrowserClickableDescriptor[]>(() => {
        const selector = "a, button, input[type=submit], input[type=button], [role=button], [onclick]"
        const nodes = Array.from(document.querySelectorAll<HTMLElement>(selector))
        const result: BrowserClickableDescriptor[] = []
        for (const el of nodes) {
          // 过滤不可见元素
          const rect = el.getBoundingClientRect()
          if (rect.width === 0 || rect.height === 0) continue
          const style = window.getComputedStyle(el)
          if (style.display === "none" || style.visibility === "hidden") continue
          // 过滤 disabled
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
          // 推荐 selector：优先 #id > [name] > [aria-label] > [href] > tag
          let sel: string = tagName
          if (id) sel = `#${id}`
          else if (name) sel = `${tagName}[name="${name}"]`
          else if (ariaLabel) sel = `${tagName}[aria-label="${ariaLabel}"]`
          else if (href && tag === "a") sel = `a[href="${href}"]`
          // 用户可读 label：textContent > aria-label > title > href > id > type
          let label = (el.textContent ?? "").trim()
          if (!label) label = ariaLabel
          if (!label) label = el.getAttribute("title") ?? ""
          if (!label && href) label = href
          if (!label) label = id || name || type || tagName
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
      return items
    },

    async waitForSelector(selector, options) {
      if (pageClosed || page.isClosed()) {
        throw new Error("浏览器会话已关闭，无法等待选择器。请重新打开动态浏览器。")
      }
      await page.waitForSelector(selector, { timeout: options?.timeoutMs ?? 30_000 })
    },

    // Phase 1 改造点：主动截图（viewer JPEG 流依赖此方法）
    // 注：playwright-core 的 PageScreenshotOptions 不支持 encoding；
    // 用 Buffer 路径转 base64
    async screenshot(options?: ScreenshotOptions): Promise<string> {
      // page 已关闭：返回 1x1 透明 PNG base64（避免前端 img onError 循环闪烁）
      // 1x1 透明 PNG，长度固定，让前端看到"空白画面"而非"加载失败"
      const PLACEHOLDER_PNG_BASE64 =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="
      if (pageClosed || page.isClosed()) {
        pageClosed = true
        return PLACEHOLDER_PNG_BASE64
      }
      // P0 修复（2026-07-24）：支持 JPEG 压缩，解决多模态 API 图片过大导致 400 错误。
      const shotOpts: { type: "png" | "jpeg"; quality?: number } = {
        type: options?.type ?? "png",
      }
      if (shotOpts.type === "jpeg" && options?.quality !== undefined) {
        shotOpts.quality = options.quality
      }
      try {
        const buf = await page.screenshot(shotOpts)
        return Buffer.from(buf).toString("base64")
      } catch (err) {
        // 截图失败：检测是否为 page 失效，标记 pageClosed
        const errMsg = err instanceof Error ? err.message : String(err)
        if (
          errMsg.includes("Target page, context or browser has been closed") ||
          errMsg.includes("Target closed") ||
          errMsg.includes("Connection closed") ||
          errMsg.includes("Browser has been closed") ||
          errMsg.includes("Page has been closed")
        ) {
          pageClosed = true
        }
        // 返回占位 PNG，让前端 img onLoad 触发（不会循环闪烁）
        return PLACEHOLDER_PNG_BASE64
      }
    },

    // Phase 1 改造点 C4：close() 返回 storageState，让上层决定是否回写 BrowserProfile
    async close(): Promise<{ storageState?: string }> {
      // 2026-09-10：统一走 exportStorageState()，避免"导出逻辑只存在于 close()"导致
      // 上层无法在会话存续期间做周期性 checkpoint。
      const storageState = await exportStorageStateInternal()
      try {
        await page.close()
      } catch {
        // 页面可能已销毁
      }
      try {
        await context.close()
      } catch {
        // context 可能已销毁
      }
      return { storageState }
    },

    // 2026-09-10 新增（Cookie 记忆闭环）：显式导出登录态，供周期性 checkpoint 使用。
    // 必须在 context.close() 之前调用。
    async exportStorageState(): Promise<string | undefined> {
      return exportStorageStateInternal()
    },
  }

  return session
}

/**
 * 创建 Playwright Browser 实例（Chromium）。
 *
 * Phase 1 改造点 C5：扩签名 + 加 `--remote-debugging-port` + 返回 viewer 接入信息，
 * 让上层能 attach CDP（viewer / DevTools）。
 *
 * 调用方负责管理浏览器生命周期（启动/关闭）。
 * 建议：单 session 用法（API route 一次性 launch + close）。
 *
 * Serverless 环境注意事项：
 * - headless: true（无显示器环境）
 * - --no-sandbox（容器环境需要）
 * - --disable-dev-shm-usage（避免 /dev/shm 空间不足）
 *
 * 修复（2026-08-03）：
 * - 移除 --single-process：这是反模式，Chromium 多进程架构在单进程模式下不稳定，
 *   在 Docker 容器中容易导致浏览器启动后立即崩溃（但 launch 不报错），
 *   后续 page.goto 调用报 "Target page, context or browser has been closed"。
 * - 添加启动后健康检查：launch 后立即创建测试 page + 执行 about:blank 导航，
 *   验证浏览器真正可用，崩溃时立即抛错（避免 registry 持有死的引用）。
 * - 监听 disconnected 事件：浏览器崩溃时记录日志，便于诊断。
 */
export interface CreatePlaywrightBrowserOptions {
  /** 远程调试端口；0 = 由 Chromium 自行分配（推荐；Phase 1 不依赖固定端口） */
  port?: number
  /** 是否 headless；默认 true */
  headless?: boolean
}

export interface PlaywrightBrowserHandle {
  browser: Browser
  /** 实际绑定的远程调试端口（Chromium 启动后从 args 解析得到；Phase 1 用请求端口） */
  port: number
  /**
   * CDP 接入 URL：构造为 `http://127.0.0.1:<port>/json/version`
   * 客户端拿到后调一次 GET 即可拿真正的 ws URL（Playwright 的 wsEndpoint() 在
   * 纯 chromium.launch() 模式下不可用，本接口用 HTTP 端点代替）。
   */
  cdpHttpEndpoint: string
}

export async function createPlaywrightBrowser(
  opts: CreatePlaywrightBrowserOptions = {},
): Promise<PlaywrightBrowserHandle> {
  const port = opts.port ?? 0
  const headless = opts.headless ?? true

  // 修复（2026-08-04）：Playwright 1.61 headless:true 默认查找 chrome-headless-shell-XXXX，
  // 但 npmmirror 镜像可能只同步了 chromium-XXXX 而缺失 chromium_headless_shell-XXXX。
  // 通过 executablePath 显式指定使用 chromium 二进制（headful 版本以 --headless 模式运行），
  // 兜底找不到 chrome-headless-shell 的问题。
  //
  // 查找顺序：
  // 1. 环境变量 PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH（用户/部署可显式覆盖）
  // 2. /home/hermes/.cache/ms-playwright/chromium-*/chrome-linux64/chrome（容器内 Playwright 下载路径）
  // 3. 不指定（让 Playwright 自行解析，可能失败）
  const fs = await import("node:fs")
  const path = await import("node:path")
  let executablePath: string | undefined = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  if (!executablePath) {
    // 修复（2026-08-28）：跨版本/跨架构兜底查找 Chromium 二进制。
    //   - 目录前缀：chrome-linux64（新版 Chrome-for-Testing 布局，x86_64）
    //             与 chrome-linux（旧版 / ARM64）
    //   - 缓存根：HOME、/home/hermes、/root（容器内 non-root 用户 hermes）
    //   之前只搜 HOME/.cache/ms-playwright 的 chrome-linux64，若版本/架构不同会
    //   找不到 executablePath，落到 Playwright 自行解析，在 headless:true 下可能
    //   报 "Executable doesn't exist" 而 500。
    const leafCandidates = ["chrome-linux64", "chrome-linux"]
    const cacheRoots = [
      path.join(process.env.HOME || "/home/hermes", ".cache", "ms-playwright"),
      "/home/hermes/.cache/ms-playwright",
      "/root/.cache/ms-playwright",
    ].filter((p, i, arr) => arr.indexOf(p) === i)

    const foundPath = (() => {
      for (const cacheRoot of cacheRoots) {
        if (!fs.existsSync(cacheRoot)) continue
        const dirs = fs.readdirSync(cacheRoot).sort().reverse() // 取最新版本
        for (const dir of dirs) {
          if (!dir.startsWith("chromium-") || dir.includes("headless_shell")) continue
          for (const leaf of leafCandidates) {
            const chromePath = path.join(cacheRoot, dir, leaf, "chrome")
            if (fs.existsSync(chromePath)) return chromePath
          }
        }
      }
      return undefined
    })()
    executablePath = foundPath
  }

  const browser = await chromium.launch({
    headless,
    ...(executablePath ? { executablePath } : {}),
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
      // 注意：移除 --single-process（反模式）
      //   Chromium 多进程架构在单进程模式下不稳定，Docker 容器中容易崩溃
      //   详见 https://github.com/microsoft/playwright/issues/8579
      // Phase 1：暴露 CDP，便于 viewer 与外部 devtools 接管
      `--remote-debugging-port=${port}`,
      "--remote-allow-origins=*",
      // Phase 5.8：stealth —— 移除自动化检测标志
      "--disable-blink-features=AutomationControlled",
      "--disable-features=IsolateOrigins,site-per-process",
      "--disable-infobars",
      "--window-size=1920,1080",
      // 修复（2026-08-04 v3）：容器优化参数，防止 Chromium 后台请求被墙资源 + 减少内存
      //   --disable-background-networking：禁用 Safe Browsing / Component Updater 等后台请求
      //     这些请求访问 Google 服务器，国内服务器会 hang 住，长跑下堆积连接导致崩溃
      //   --disable-background-timer-throttling：禁用后台计时器节流
      //   --disable-renderer-backgrounding：防止渲染进程被降优先级
      //   --memory-pressure-off：禁用内存压力通知，防止 Chromium 自杀 tab
      //   --disable-component-update：禁用组件更新
      //   --disable-extensions：禁用扩展
      //   --disable-default-apps：禁用默认应用
      "--disable-background-networking",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--memory-pressure-off",
      "--disable-component-update",
      "--disable-extensions",
      "--disable-default-apps",
      // 注意：不能传 --user-data-dir 给 launch()，Playwright 会报错。
      // read_only 文件系统下用户数据目录可写性由 tmpfs /home/hermes/.config 解决。
      // Playwright 1.61 内部会创建临时 user-data-dir，需要 /tmp 可写（已挂载 tmpfs）。
    ],
  })

  // 监听 disconnected 事件：浏览器崩溃时记录日志
  // 注：pageClosed 标记由 createPlaywrightSession 中的 disconnected 监听设置（行 165-167），
  //     这里仅记录日志，避免重复设置（pageClosed 在 createPlaywrightBrowser 作用域不可见）。
  browser.on("disconnected", () => {
    console.error("[playwright-session] Browser disconnected (崩溃或被外部杀掉)")
  })

  // 启动后健康检查：创建测试 page + 导航 about:blank
  // 如果浏览器启动后立即崩溃（但 launch 未报错），这里会捕获到
  try {
    const testContext = await browser.newContext()
    const testPage = await testContext.newPage()
    await testPage.goto("about:blank", { timeout: 5000 })
    await testPage.close()
    await testContext.close()
  } catch (err) {
    // 健康检查失败：浏览器已死，清理并抛出明确错误
    try { await browser.close() } catch {}
    throw new Error(
      `Chromium 启动后健康检查失败（浏览器可能已崩溃）：${err instanceof Error ? err.message : String(err)}`,
    )
  }

  return {
    browser,
    port,
    cdpHttpEndpoint: `http://127.0.0.1:${port}/json/version`,
  }
}
