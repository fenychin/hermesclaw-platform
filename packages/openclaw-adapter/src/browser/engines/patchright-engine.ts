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
import { buildSearchUrl as resolveSearchUrl } from "../search-url-builder"
// SEARCH-P2-#101：复用 L1 的分级识别
import { classifyAntiBot } from "./playwright-stealth-engine"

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
        const searchUrl = resolveSearchUrl({ target: task.target })
        // patchright 通常需要更长的网络空闲等待
        await session.goto(searchUrl, { timeoutMs: task.plan.timeoutMs, waitUntil: "networkidle" })

        const pageContent = await session.getContent()
        const results = deps.entityExtractor.extract(pageContent, task.target)

        if (detectAntiBot(pageContent, pageContent.url)) {
          const ab = classifyAntiBot(pageContent, pageContent.url)
          return {
            success: false,
            failureReason: ab.reason,
            errorMessage: `patchright 仍检测到 anti-bot 挑战（${ab.signal}）`,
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

// SEARCH-P2-#101：复用 playwright-stealth 的分级识别
function detectAntiBot(content: BrowserPageContent, url?: string): boolean {
  return classifyAntiBot(content, url).detected
}

function classifyError(err: unknown): SearchFailureReason {
  if (err instanceof Error) {
    if (err.name === "TimeoutError" || err.message.toLowerCase().includes("timeout")) return "timeout"
    if (err.message.toLowerCase().includes("net") || err.message.toLowerCase().includes("connect")) return "network_error"
    if (err.message.toLowerCase().includes("auth")) return "authentication_failed"
  }
  return "parse_failed"
}
