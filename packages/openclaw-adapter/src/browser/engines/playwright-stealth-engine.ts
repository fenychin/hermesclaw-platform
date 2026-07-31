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
import { buildSearchUrl as resolveSearchUrl } from "../search-url-builder"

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
        // 导航到目标（P2 #10：识别 URL vs 搜索词）
        const searchUrl = resolveSearchUrl({ target: task.target })
        await session.goto(searchUrl, { timeoutMs: task.plan.timeoutMs, waitUntil: "domcontentloaded" })

        const pageContent = await session.getContent()
        const results = deps.entityExtractor.extract(pageContent, task.target)

        if (detectAntiBot(pageContent, pageContent.url)) {
          const ab = classifyAntiBot(pageContent, pageContent.url)
          return {
            success: false,
            failureReason: ab.reason,
            errorMessage: `页面检测到 anti-bot 挑战（${ab.signal}）`,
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

// SEARCH-P2-#101：CF / captcha / 通用 anti-bot 分级识别
//   返回具体 SearchFailureReason（不混到 parse_failed）让前端/L3 接管可差异化
export type AntiBotClassification = {
  detected: boolean
  reason: SearchFailureReason
  signal: string
}

export function classifyAntiBot(
  content: BrowserPageContent,
  url?: string,
): AntiBotClassification {
  const u = url ?? content.url
  const haystack = (content.html + " " + content.title + " " + (u ?? "")).toLowerCase()

  // 判断是否为搜索引擎 SERP 页（Bing/Google/DuckDuckGo）
  // SERP 页面会包含 cf-turnstile/g-recaptcha 等框架脚本埋点，但不是实际挑战页
  let isSerp = false
  try {
    if (u) {
      const parsed = new URL(u)
      const serpHosts = new Set([
        "www.bing.com", "cn.bing.com", "www.duckduckgo.com", "duckduckgo.com",
        "html.duckduckgo.com", "lite.duckduckgo.com", "www.google.com", "www.google.com.hk",
        "www.google.cn", "search.yahoo.com", "sg.search.yahoo.com",
        "www.baidu.com", "m.baidu.com", "www.so.com", "www.sogou.com", "swisscows.com",
      ])
      isSerp = serpHosts.has(parsed.hostname) ||
        (parsed.pathname.toLowerCase().includes("/search") && (parsed.searchParams.has("q") || parsed.searchParams.has("query") || parsed.searchParams.has("wd")))
    }
  } catch {
    // ignore
  }

  // 优先识别 CF challenge（精确到 "Just a moment…" 等关键字）
  const cfSignals = ["just a moment", "cf-browser-verification", "cf-chl-bypass", "challenge-platform/h/b", "cf-mitigated: challenge", "attention required!"]
  for (const sig of cfSignals) {
    if (haystack.includes(sig)) {
      return { detected: true, reason: "cloudflare_challenge", signal: sig }
    }
  }

  // 通用 captcha（reCAPTCHA / hCaptcha / turnstile）
  // 仅当 captcha 框架信号 + 实际动作/要求/挑战 词同时存在时才判定，避免 SERP 脚本埋点误报
  const captchaSignals = ["g-recaptcha", "h-captcha", "grecaptcha.execute", "cf-turnstile", "turnstile"]
  const actionWords = ["verify", "required", "solve", "challenge", "security check", "verification", "validate", "complete", "robot"]
  for (const sig of captchaSignals) {
    if (haystack.includes(sig)) {
      // 如果是 SERP 页，只在搭配 challenge/verify 等动作词（紧邻上下文）时才判定
      if (isSerp) {
        const hasActionNear = actionWords.some(w => {
          const idx = haystack.indexOf(sig)
          if (idx < 0) return false
          const before = haystack.substring(Math.max(0, idx - 200), idx)
          const after = haystack.substring(idx, Math.min(haystack.length, idx + sig.length + 400))
          return (before + " " + after).includes(w)
        })
        if (!hasActionNear) continue
      }
      return { detected: true, reason: "captcha_required", signal: sig }
    }
  }

  // 其它 anti-bot（保留为 parse_failed）
  const otherSignals = [
    "please verify you are human",
    "are you a robot",
    "unusual traffic from your network",
    "unusual activity detected",
    "suspicious activity",
    "to continue, please",
    "we have detected some unusual activity",
  ]
  for (const sig of otherSignals) {
    if (haystack.includes(sig)) {
      return { detected: true, reason: "parse_failed", signal: sig }
    }
  }
  return { detected: false, reason: "parse_failed", signal: "" }
}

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
