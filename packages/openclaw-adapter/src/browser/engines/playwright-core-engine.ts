/**
 * Playwright Core Engine — L1 浏览器引擎（基于 playwright-core 硬依赖）
 *
 * 三域原则第二域：OpenClaw Execution Runtime。
 *
 * 与 playwright-stealth-engine 的区别：
 * - 不依赖可选 peer deps（playwright-extra / patchright）
 * - 直接使用 playwright-core（已安装的硬依赖）
 * - 通过 SessionManager 注入的 BrowserSession 执行页面操作
 * - 适用于 L1/L2 引擎不可用时的降级路径
 *
 * 这是搜索功能的保底引擎：只要 playwright-core 安装了 Chromium，就能工作。
 */

import type {
  SearchFailureReason,
  SearchTaskEnvelope,
} from "@hermesclaw/event-contracts"
import type {
  BrowserEngine,
  BrowserPageContent,
  BrowserSession,
  EngineResult,
  SearchResultItem,
} from "../types"
import type { EntityExtractor } from "../entity-extractor"
import { buildSearchUrl as resolveSearchUrl } from "../search-url-builder"
import { classifyAntiBot } from "./playwright-stealth-engine"

export interface PlaywrightCoreEngineDeps {
  /** 实体提取器 */
  entityExtractor: EntityExtractor
}

export function createPlaywrightCoreEngine(deps: PlaywrightCoreEngineDeps): BrowserEngine {
  return {
    id: "playwright-core",
    async execute(task, session): Promise<EngineResult> {
      const startedAt = Date.now()

      try {
        // 导航到目标（P2 #10：识别 URL vs 搜索词）
        const searchUrl = resolveSearchUrl({ target: task.target })
        await session.goto(searchUrl, { timeoutMs: task.plan.timeoutMs, waitUntil: "domcontentloaded" })

        const pageContent = await session.getContent()

        // anti-bot 检测
        const ab = classifyAntiBot(pageContent, pageContent.url)
        if (ab.detected) {
          return {
            success: false,
            failureReason: ab.reason,
            errorMessage: `页面检测到 anti-bot 挑战（${ab.signal}）`,
            pageContent,
            results: [],
            durationMs: Date.now() - startedAt,
          }
        }

        const results = deps.entityExtractor.extract(pageContent, task.target)

        return {
          success: results.length > 0,
          failureReason: results.length === 0 ? ("parse_failed" as SearchFailureReason) : undefined,
          errorMessage: results.length === 0 ? "未能从页面提取有效结果" : undefined,
          pageContent,
          results,
          durationMs: Date.now() - startedAt,
        }
      } catch (err) {
        return {
          success: false,
          failureReason: classifyError(err),
          errorMessage: err instanceof Error ? err.message : String(err),
          durationMs: Date.now() - startedAt,
        }
      }
    },
  }
}

function classifyError(err: unknown): SearchFailureReason {
  if (err instanceof Error) {
    if (err.name === "TimeoutError" || err.message.toLowerCase().includes("timeout")) return "timeout"
    if (err.message.toLowerCase().includes("net") || err.message.toLowerCase().includes("connect")) return "network_error"
    if (err.message.toLowerCase().includes("auth")) return "authentication_failed"
  }
  return "parse_failed"
}
