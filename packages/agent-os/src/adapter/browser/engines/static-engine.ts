/**
 * Static / HTML Fast Path Engine — 静态快速路径（SEARCH-V3-#C2 L0 增强）
 *
 * 三域原则第二域：OpenClaw Execution Runtime。
 * 当任务允许时优先使用 fetch 获取页面 HTML，避免启动重型浏览器。
 * 适用于明确给出 URL 列表或简单搜索页的场景。
 *
 * SEARCH-V3-#C2 增强：
 * 1. SSRF 防护：fetch 前校验 URL，阻断 localhost/私网/metadata/非 HTTP(S) 协议
 * 2. 内容提取：用 extractMainContent 替代原始 HTML，识别登录墙/CAPTCHA/Cloudflare/付费墙
 * 3. 质量评估：用 evaluateContentQuality 判定是否需要降级到 L1（JS 空壳/低质量/拦截页）
 * 4. 不默认抓取子链接（除非 Hermes plan 显式要求）
 * 5. 结构化 failureReason：cloudflare_challenge / captcha_required / authentication_required / paywall
 */

import type {
  SearchFailureReason,
  SearchTaskEnvelope,
} from "../../../event-contracts"
import type {
  BrowserEngine,
  BrowserPageContent,
  EngineResult,
} from "../types"
import type { EntityExtractor } from "../entity-extractor"
import { buildSearchUrl as resolveSearchUrl } from "../search-url-builder"
import { checkSsrf, checkRedirectSsrf } from "../ssrf-guard"
import { extractMainContent } from "../content-extractor"
import { evaluateContentQuality, isLowQuality } from "../content-quality"

export interface StaticEngineDeps {
  /** 自定义 fetch 实现（用于测试注入） */
  fetch?: typeof globalThis.fetch
  /** 实体提取器 */
  entityExtractor: EntityExtractor
}

/** Content-Type 白名单（仅允许文本类内容） */
const ALLOWED_CONTENT_TYPES = new Set([
  "text/html",
  "text/plain",
  "application/xhtml+xml",
  "application/xml",
])

/** 将 Headers 展平为普通对象（兼容 DOM / undici 两种 Headers 实现） */
function collectHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {}
  headers.forEach((value, key) => {
    out[key] = value
  })
  return out
}

/** 最大响应体大小（5MB，防止内存爆炸） */
const MAX_RESPONSE_BODY_BYTES = 5 * 1024 * 1024

/** 最大重定向次数 */
const MAX_REDIRECTS = 3

export function createStaticEngine(deps: StaticEngineDeps): BrowserEngine {
  const fetchImpl = deps.fetch ?? globalThis.fetch

  return {
    id: "static-fast-path",
    async execute(task): Promise<EngineResult> {
      const startedAt = Date.now()
      try {
        const url = resolveSearchUrl({ target: task.target })

        // ─── SEARCH-V3-#C2 Step 1: SSRF 防护 ──────────────────────
        const ssrfCheck = checkSsrf(url)
        if (!ssrfCheck.ok) {
          return {
            success: false,
            failureReason: "network_error" as SearchFailureReason,
            errorMessage: `SSRF 拦截: ${ssrfCheck.reason}`,
            durationMs: Date.now() - startedAt,
          }
        }

        // ─── Step 2: 执行 fetch（手动跟随重定向以校验安全性） ────
        const controller = new AbortController()
        const timeout = setTimeout(() => controller.abort(), Math.min(task.plan.timeoutMs, 15_000))

        let finalUrl = url
        let response: Response | null = null
        let redirectCount = 0
        let currentUrl = url

        // 手动重定向循环（最多 MAX_REDIRECTS 次）
        while (redirectCount <= MAX_REDIRECTS) {
          const res = await fetchImpl(currentUrl, {
            signal: controller.signal,
            redirect: "manual", // 手动处理重定向以校验安全性
            headers: {
              "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
              Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8",
              "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
            },
          })

          // 检查是否是重定向
          if (res.status >= 300 && res.status < 400) {
            const location = res.headers.get("location")
            if (!location) {
              response = res
              break
            }
            // 构造完整重定向 URL
            const redirectUrl = new URL(location, currentUrl).href
            // SEARCH-V3-#C2: 校验重定向目标是否安全
            const redirectSsrf = checkRedirectSsrf(redirectUrl, url)
            if (!redirectSsrf.ok) {
              clearTimeout(timeout)
              return {
                success: false,
                failureReason: "network_error" as SearchFailureReason,
                errorMessage: `重定向 SSRF 拦截: ${redirectSsrf.reason}`,
                durationMs: Date.now() - startedAt,
              }
            }
            redirectCount++
            currentUrl = redirectUrl
            finalUrl = redirectUrl
            continue
          }

          response = res
          break
        }

        clearTimeout(timeout)

        if (!response) {
          return {
            success: false,
            failureReason: "network_error" as SearchFailureReason,
            errorMessage: `重定向次数超限 (${MAX_REDIRECTS})`,
            durationMs: Date.now() - startedAt,
          }
        }

        if (!response.ok) {
          return {
            success: false,
            failureReason: classifyHttpStatus(response.status),
            errorMessage: `HTTP ${response.status}`,
            durationMs: Date.now() - startedAt,
          }
        }

        // ─── Step 3: Content-Type 白名单校验 ─────────────────────
        const contentType = response.headers.get("content-type") ?? ""
        const contentTypeMain = contentType.split(";")[0].trim().toLowerCase()
        if (contentTypeMain && !ALLOWED_CONTENT_TYPES.has(contentTypeMain)) {
          return {
            success: false,
            failureReason: "parse_failed" as SearchFailureReason,
            errorMessage: `Content-Type "${contentTypeMain}" 不在白名单`,
            durationMs: Date.now() - startedAt,
          }
        }

        // ─── Step 4: 读取响应体（带大小限制）─────────────────────
        const contentLength = Number(response.headers.get("content-length") ?? "0")
        if (contentLength > MAX_RESPONSE_BODY_BYTES) {
          return {
            success: false,
            failureReason: "parse_failed" as SearchFailureReason,
            errorMessage: `响应体过大 (${contentLength} bytes > ${MAX_RESPONSE_BODY_BYTES} bytes)`,
            durationMs: Date.now() - startedAt,
          }
        }

        // 使用 ReadableStream 读取并限制大小
        const html = await readBodyWithLimit(response, MAX_RESPONSE_BODY_BYTES)

        // ─── Step 5: 内容提取（替代原始 HTML 处理）────────────────
        const extracted = extractMainContent(html)

        const pageContent: BrowserPageContent = {
          url: finalUrl,
          title: extracted.title,
          html: extracted.html,
          statusCode: response.status,
          headers: collectHeaders(response.headers),
        }

        // ─── Step 6: 识别特殊页面类型（优先于内容提取）────────────
        // 6a. Cloudflare 挑战页（headers + body 双判）
        const serverHeader = response.headers.get("server") ?? ""
        const cfMitigated = response.headers.get("cf-mitigated") ?? ""
        if (
          cfMitigated === "1" ||
          serverHeader.toLowerCase().includes("cloudflare") ||
          extracted.isCloudflarePage
        ) {
          return {
            success: false,
            failureReason: "cloudflare_challenge" as SearchFailureReason,
            errorMessage: `Cloudflare 拦截：Server=${serverHeader || "(empty)"} cfMitigated=${cfMitigated || "(empty)"}`,
            pageContent,
            results: [],
            durationMs: Date.now() - startedAt,
          }
        }

        // 6b. CAPTCHA 页
        if (extracted.isCaptchaPage) {
          return {
            success: false,
            failureReason: "captcha_required" as SearchFailureReason,
            errorMessage: "页面要求完成 CAPTCHA 验证",
            pageContent,
            results: [],
            durationMs: Date.now() - startedAt,
          }
        }

        // 6c. 登录墙
        if (extracted.isLoginPage) {
          return {
            success: false,
            failureReason: "authentication_failed" as SearchFailureReason,
            errorMessage: "页面需要登录才能查看内容",
            pageContent,
            results: [],
            durationMs: Date.now() - startedAt,
          }
        }

        // 6d. 付费墙
        if (extracted.isPaywallPage) {
          return {
            success: false,
            failureReason: "parse_failed" as SearchFailureReason,
            errorMessage: "页面内容受付费墙保护",
            pageContent,
            results: [],
            durationMs: Date.now() - startedAt,
          }
        }

        // ─── Step 7: 内容质量评估 ────────────────────────────────
        // 传入 finalUrl，便于 content-quality 对 Bing/Google/DuckDuckGo 等 SERP 页放宽阈值
        const quality = evaluateContentQuality(extracted, html, finalUrl)

        // 7a. 如果质量低（JS 空壳/拦截页/高模板占比），返回 parse_failed 触发 L1 降级
        if (isLowQuality(quality, finalUrl)) {
          return {
            success: false,
            failureReason: "parse_failed" as SearchFailureReason,
            errorMessage: `内容质量不达标: readableChars=${quality.readableChars}, boilerplateRatio=${quality.boilerplateRatio}, isLikelyBlockedPage=${quality.isLikelyBlockedPage}, isSerp=${quality.isSerp}`,
            pageContent,
            results: [],
            durationMs: Date.now() - startedAt,
          }
        }

        // ─── Step 8: 实体提取（保留原有逻辑）─────────────────────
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

/**
 * 读取响应体并限制大小。
 * 如果超过限制，返回已读取的部分（截断）。
 */
async function readBodyWithLimit(response: Response, limitBytes: number): Promise<string> {
  // 如果 response.body 不可用（如测试环境），回退到 text()
  if (!response.body) {
    const text = await response.text()
    return text.length > limitBytes ? text.slice(0, limitBytes) : text
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder("utf-8")
  let result = ""
  let totalBytes = 0

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      totalBytes += value.byteLength
      if (totalBytes > limitBytes) {
        // 截断到限制大小
        const remaining = limitBytes - (totalBytes - value.byteLength)
        if (remaining > 0) {
          result += decoder.decode(value.slice(0, remaining), { stream: true })
        }
        break
      }
      result += decoder.decode(value, { stream: true })
    }
    result += decoder.decode() // flush
  } finally {
    reader.releaseLock()
  }

  return result
}

/**
 * 根据 HTTP 状态码分类失败原因。
 */
function classifyHttpStatus(status: number): SearchFailureReason {
  if (status === 401 || status === 403) return "authentication_failed" as SearchFailureReason
  if (status === 404 || status === 410) return "parse_failed" as SearchFailureReason
  if (status === 429) return "network_error" as SearchFailureReason
  if (status >= 500) return "engine_unavailable" as SearchFailureReason
  return "network_error" as SearchFailureReason
}

function classifyError(err: unknown): SearchFailureReason {
  if (err instanceof Error) {
    if (err.name === "AbortError" || err.message.toLowerCase().includes("timeout")) return "timeout"
    if (err.message.toLowerCase().includes("fetch")) return "network_error"
  }
  return "parse_failed"
}
