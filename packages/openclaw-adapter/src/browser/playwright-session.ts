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
import type { BrowserSessionProfile } from "@hermesclaw/event-contracts"
import type { BrowserSession, BrowserPageContent } from "./types"

export interface PlaywrightSessionDeps {
  /** 浏览器实例（由上层管理生命周期） */
  browser: Browser
  /** 会话配置 */
  profile: BrowserSessionProfile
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
  const contextOptions: Parameters<Browser["newContext"]>[0] = {
    javaScriptEnabled: profile.javaScriptEnabled ?? true,
    userAgent: profile.userAgent,
    proxy: proxyUrl ? { server: proxyUrl } : undefined,
    viewport: profile.viewport,
  }

  // 2. 创建 Context + Page
  const context = await browser.newContext(contextOptions)
  const page = await context.newPage()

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
  const session: BrowserSession = {
    sessionId: profile.sessionId,
    currentUrl: undefined,
    proxyUrl,

    async goto(url, options) {
      lastResponseMeta = null
      const timeout = options?.timeoutMs ?? 30_000
      const waitUntil = options?.waitUntil ?? "domcontentloaded"
      await page.goto(url, { timeout, waitUntil })
      session.currentUrl = page.url()
    },

    async getContent(): Promise<BrowserPageContent> {
      const url = page.url()
      const title = await page.title()
      const html = await page.content()

      return {
        url,
        title,
        html,
        statusCode: lastResponseMeta?.statusCode ?? 200,
        headers: lastResponseMeta?.headers ?? {},
      }
    },

    async click(selector) {
      await page.click(selector)
    },

    async fill(selector, value) {
      await page.fill(selector, value)
    },

    async waitForSelector(selector, options) {
      await page.waitForSelector(selector, { timeout: options?.timeoutMs ?? 30_000 })
    },

    async close() {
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
    },
  }

  return session
}

/**
 * 创建 Playwright Browser 实例（Chromium）。
 *
 * 调用方负责管理浏览器生命周期（启动/关闭）。
 * 建议：应用启动时创建一次，应用关闭时 browser.close()。
 *
 * Serverless 环境注意事项：
 * - headless: true（无显示器环境）
 * - --no-sandbox（容器环境需要）
 * - --disable-dev-shm-usage（避免 /dev/shm 空间不足）
 * - --single-process（Serverless 单进程模式）
 */
export async function createPlaywrightBrowser(): Promise<Browser> {
  return chromium.launch({
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
      "--single-process",
    ],
  })
}
