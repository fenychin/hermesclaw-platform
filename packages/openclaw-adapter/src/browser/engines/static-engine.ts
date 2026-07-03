/**
 * Static / HTML Fast Path Engine — 静态快速路径
 *
 * 三域原则第二域：OpenClaw Execution Runtime。
 * 当任务允许时优先使用 fetch 获取页面 HTML，避免启动重型浏览器。
 * 适用于明确给出 URL 列表或简单搜索页的场景。
 */

import type {
  SearchFailureReason,
  SearchTaskEnvelope,
} from "@hermesclaw/event-contracts"
import type {
  BrowserEngine,
  BrowserPageContent,
  EngineResult,
} from "../types"
import type { EntityExtractor } from "../entity-extractor"

export interface StaticEngineDeps {
  /** 自定义 fetch 实现（用于测试注入） */
  fetch?: typeof globalThis.fetch
  /** 实体提取器 */
  entityExtractor: EntityExtractor
}

export function createStaticEngine(deps: StaticEngineDeps): BrowserEngine {
  const fetchImpl = deps.fetch ?? globalThis.fetch

  return {
    id: "static-fast-path",
    async execute(task): Promise<EngineResult> {
      const startedAt = Date.now()
      try {
        const url = buildSearchUrl(task)
        const controller = new AbortController()
        const timeout = setTimeout(() => controller.abort(), Math.min(task.plan.timeoutMs, 10_000))

        const res = await fetchImpl(url, {
          signal: controller.signal,
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
            Accept: "text/html",
          },
        })
        clearTimeout(timeout)

        if (!res.ok) {
          return {
            success: false,
            failureReason: "engine_unavailable" as SearchFailureReason,
            errorMessage: `HTTP ${res.status}`,
            durationMs: Date.now() - startedAt,
          }
        }

        const html = await res.text()
        const pageContent: BrowserPageContent = {
          url,
          title: extractTitle(html),
          html,
          statusCode: res.status,
          headers: Object.fromEntries(res.headers.entries()),
        }
        const results = deps.entityExtractor.extract(pageContent, task.target)

        return {
          success: results.length > 0,
          failureReason: results.length === 0 ? ("parse_failed" as SearchFailureReason) : undefined,
          errorMessage: results.length === 0 ? "静态路径未提取到结果" : undefined,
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

function extractTitle(html: string): string {
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  return match?.[1]?.trim() ?? ""
}

function classifyError(err: unknown): SearchFailureReason {
  if (err instanceof Error) {
    if (err.name === "AbortError" || err.message.toLowerCase().includes("timeout")) return "timeout"
    if (err.message.toLowerCase().includes("fetch")) return "network_error"
  }
  return "parse_failed"
}
