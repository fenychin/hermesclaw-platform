/**
 * Patchright Engine — L2 备用浏览器引擎
 *
 * 三域原则第二域：OpenClaw Execution Runtime。
 * 当 L1 playwright-stealth 触发 anti-bot 时降级使用。
 * 通过依赖注入接收 patchright 实例，避免包内直接 import 可选依赖。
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
} from "../types"
import type { EntityExtractor } from "../entity-extractor"

export interface PatchrightEngineDeps {
  /** patchright 实例（由上层注入） */
  patchright?: unknown
  /** 实体提取器 */
  entityExtractor: EntityExtractor
}

export function createPatchrightEngine(deps: PatchrightEngineDeps): BrowserEngine {
  return {
    id: "patchright",
    async execute(task, session): Promise<EngineResult> {
      const startedAt = Date.now()
      if (!deps.patchright) {
        return {
          success: false,
          failureReason: "engine_unavailable" as SearchFailureReason,
          errorMessage: "patchright 未安装或未注入",
          durationMs: Date.now() - startedAt,
        }
      }

      try {
        const searchUrl = buildSearchUrl(task)
        // patchright 通常需要更长的网络空闲等待
        await session.goto(searchUrl, { timeoutMs: task.plan.timeoutMs, waitUntil: "networkidle" })

        const pageContent = await session.getContent()
        const results = deps.entityExtractor.extract(pageContent, task.target)

        if (detectAntiBot(pageContent)) {
          return {
            success: false,
            failureReason: "parse_failed" as SearchFailureReason,
            errorMessage: "patchright 仍检测到 anti-bot 挑战",
            pageContent,
            results,
            durationMs: Date.now() - startedAt,
          }
        }

        return {
          success: results.length > 0,
          failureReason: results.length === 0 ? ("parse_failed" as SearchFailureReason) : undefined,
          errorMessage: results.length === 0 ? "patchright 未能提取有效结果" : undefined,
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
