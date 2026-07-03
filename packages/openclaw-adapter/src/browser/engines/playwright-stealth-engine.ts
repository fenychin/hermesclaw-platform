/**
 * Playwright Stealth Engine — L1 浏览器引擎
 *
 * 三域原则第二域：OpenClaw Execution Runtime。
 * 通过依赖注入接收 playwright-extra 实例，避免包内直接 import 可选依赖。
 * 如果运行时未提供 playwright 实例，返回 engine_unavailable。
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

export interface PlaywrightStealthEngineDeps {
  /** playwright-extra 实例（由上层注入） */
  playwright?: unknown
  /** 实体提取器 */
  entityExtractor: EntityExtractor
}

export function createPlaywrightStealthEngine(deps: PlaywrightStealthEngineDeps): BrowserEngine {
  return {
    id: "playwright-stealth",
    async execute(task, session): Promise<EngineResult> {
      const startedAt = Date.now()
      if (!deps.playwright) {
        return {
          success: false,
          failureReason: "engine_unavailable" as SearchFailureReason,
          errorMessage: "playwright-extra 未安装或未注入",
          durationMs: Date.now() - startedAt,
        }
      }

      try {
        // 导航到目标（优先使用 target 中的查询构造搜索 URL；此处保持通用）
        const searchUrl = buildSearchUrl(task)
        await session.goto(searchUrl, { timeoutMs: task.plan.timeoutMs, waitUntil: "domcontentloaded" })

        const pageContent = await session.getContent()
        const results = deps.entityExtractor.extract(pageContent, task.target)

        if (detectAntiBot(pageContent)) {
          return {
            success: false,
            failureReason: "parse_failed" as SearchFailureReason,
            errorMessage: "页面检测到 anti-bot 挑战",
            pageContent,
            results,
            durationMs: Date.now() - startedAt,
          }
        }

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

function buildSearchUrl(task: SearchTaskEnvelope): string {
  const query = encodeURIComponent(task.target.query)
  // 默认使用 Google；上层可通过 allowedDomains 等字段覆盖
  return `https://www.google.com/search?q=${query}`
}

function detectAntiBot(content: BrowserPageContent): boolean {
  const signals = [
    "captcha",
    "recaptcha",
    "challenge",
    "please verify",
    "are you a robot",
    "unusual traffic",
    "cf-browser-verification",
  ]
  const text = (content.html + " " + content.title).toLowerCase()
  return signals.some((s) => text.includes(s))
}

function classifyError(err: unknown): SearchFailureReason {
  if (err instanceof Error) {
    if (err.name === "TimeoutError" || err.message.toLowerCase().includes("timeout")) return "timeout"
    if (err.message.toLowerCase().includes("net") || err.message.toLowerCase().includes("connect")) return "network_error"
    if (err.message.toLowerCase().includes("auth")) return "authentication_failed"
  }
  return "parse_failed"
}
