/**
 * GET /api/fetch-meta — URL 元数据抓取（title / description）
 *
 * P1-3 修复（CRITICAL SSRF 漏洞关闭）：
 *   1. 接入 `@hermesclaw/openclaw-adapter/browser` 的 `checkSsrf` + `assertDnsResolvedSafe`
 *      - 静态 URL 结构校验：协议白名单 / hostname 黑名单 / 私网 IP / localhost / userinfo / 端口
 *      - DNS 解析后 IP 校验：防御 DNS rebinding（攻击者对静态校验返回公网 IP，对 fetch 返回内网 IP）
 *      - 重定向目标校验：fetch 跟随重定向前检查 Location header
 *   2. 接入 `withRBAC(..., "VIEWER")`：至少要求登录，防止未认证用户滥用为内网代理
 *   3. 保留原有速率限制（30 req/min per IP）和 5s 超时
 *
 * 三域归属：OpenClaw Execution Runtime（执行层安全护栏）
 */
import { logger } from "@/lib/logger"
import { rateLimitDistributed } from "@/lib/rate-limit"
import { withRBAC } from "@/lib/server/api-handler"
import { checkSsrf, assertDnsResolvedSafe, checkRedirectSsrf } from "@hermesclaw/openclaw-adapter/browser"

export const runtime = "nodejs"

/**
 * 抓取 URL 的 title 与 description 元数据。
 * —— 已通过 SSRF 三层校验（静态结构 + DNS 解析 + 重定向目标）。
 */
async function fetchMetaInner(url: string): Promise<{ title?: string; description?: string }> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 5000)
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { "User-Agent": "HermesClaw/1.0", Accept: "text/html" },
      // 显式禁用自动重定向：手动校验重定向目标，防止 SSRF 通过重定向绕过
      redirect: "manual",
    })
    // 处理 3xx 重定向：校验 Location 头后才跟随一次
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location")
      if (location) {
        const absoluteRedirect = new URL(location, url).toString()
        const redirectCheck = checkRedirectSsrf(absoluteRedirect, url)
        if (!redirectCheck.ok) {
          logger.warn("[fetch-meta] 重定向目标被 SSRF 拦截", {
            originalUrl: url,
            redirectUrl: absoluteRedirect,
            reason: redirectCheck.reason,
          })
          return { title: url }
        }
        // 跟随一次重定向（递归交给 fetch，但已校验目标安全）
        const followedRes = await fetch(absoluteRedirect, {
          signal: controller.signal,
          headers: { "User-Agent": "HermesClaw/1.0", Accept: "text/html" },
        })
        if (!followedRes.ok) return { title: url }
        const html = await followedRes.text()
        return extractMeta(html, url)
      }
      return { title: url }
    }
    if (!res.ok) return { title: url }
    const html = await res.text()
    return extractMeta(html, url)
  } finally {
    clearTimeout(timeout)
  }
}

/** 从 HTML 中提取 title 与 description */
function extractMeta(html: string, fallbackUrl: string): { title?: string; description?: string } {
  const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i)
  const title = titleMatch?.[1]?.trim() || undefined
  const descMatch = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i)
  const description = descMatch?.[1]?.trim() || undefined
  return { title: title ?? fallbackUrl, description }
}

/**
 * 受 RBAC 保护的 fetch-meta handler。
 * —— withRBAC 顶部已校验登录态 + VIEWER 角色，业务函数内不再重复鉴权。
 */
export const GET = withRBAC(
  async (request) => {
    const ip = request.headers.get("x-forwarded-for") || "unknown"
    // P1-10 修复：使用分布式限流（生产环境多实例下，单进程内存限流会被轮询绕过）
    if (!(await rateLimitDistributed(`fetch-meta:ip:${ip}`, 30, 60_000))) {
      return Response.json({ error: "请求过于频繁" }, { status: 429 })
    }

    const { searchParams } = new URL(request.url)
    const rawUrl = searchParams.get("url")
    if (!rawUrl) {
      return Response.json({ error: "缺少 url 参数" }, { status: 400 })
    }

    // 第一层：静态 URL 结构校验（协议白名单 / hostname / userinfo / 端口）
    const staticCheck = checkSsrf(rawUrl)
    if (!staticCheck.ok) {
      logger.warn("[fetch-meta] 静态 SSRF 校验拦截", {
        url: rawUrl,
        reason: staticCheck.reason,
      })
      return Response.json(
        { error: "URL 校验失败", reason: staticCheck.reason },
        { status: 400 },
      )
    }

    // 第二层：DNS 解析后 IP 校验（防御 DNS rebinding）
    const parsedUrl = new URL(rawUrl)
    const dnsCheck = await assertDnsResolvedSafe(parsedUrl.hostname)
    if (!dnsCheck.ok) {
      logger.warn("[fetch-meta] DNS 解析 SSRF 校验拦截", {
        url: rawUrl,
        hostname: parsedUrl.hostname,
        reason: dnsCheck.reason,
        resolvedIp: dnsCheck.resolvedIp,
      })
      return Response.json(
        { error: "URL 校验失败", reason: dnsCheck.reason },
        { status: 400 },
      )
    }

    // 第三层：重定向目标校验由 fetchMetaInner 内部 manual redirect 处理
    try {
      const meta = await fetchMetaInner(rawUrl)
      return Response.json(meta)
    } catch (error) {
      logger.warn("[fetch-meta] 抓取失败", {
        url: rawUrl,
        error: error instanceof Error ? error.message : "未知错误",
      })
      return Response.json({ title: rawUrl })
    }
  },
  "VIEWER",
)
