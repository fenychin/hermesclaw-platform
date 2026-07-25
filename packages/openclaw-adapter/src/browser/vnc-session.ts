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

import type { Browser, BrowserContext, Page } from "playwright-core"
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

  // 1. 通过 CDP 连接容器内 Chromium
  const browser: Browser = await chromium.connectOverCDP(cdpEndpoint, {
    timeout: 15_000,
  })

  // 2. 获取默认 context（CDP 连接时已有一个默认 context）
  const contexts = browser.contexts()
  const context: BrowserContext = contexts[0] ?? (await browser.newContext())
  const pages = context.pages()
  const page: Page = pages[0] ?? (await context.newPage())

  // 3. 跟踪当前 URL（Playwright 的 connectOverCDP 不会自动更新 page.url()）
  let _currentUrl: string = page.url()

  // 4. 返回 BrowserSession 接口（与 playwright-session.ts 实现一致）
  const session: BrowserSession = {
    sessionId: sessionId ?? "", // 由调用方通过 deps.sessionId 注入
    currentUrl: _currentUrl,
    liveViewerUrl: vncWsUrl, // VNC 模式下 viewerUrl 指向 noVNC WebSocket
    viewerWsUrl: vncWsUrl,
    cdpEndpoint,

    async close() {
      try {
        // CDP 连接模式下，close() 仅断开连接，不关闭容器内浏览器
        await browser.close()
      } catch {
        // 忽略关闭错误
      }
      return {}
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
