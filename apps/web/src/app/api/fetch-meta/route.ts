/**
 * GET /api/fetch-meta
 *
 * 抓取外部 URL 的 <title> 与 <meta name="description">。
 *
 * 三域归属：本端点复用 OpenClaw 的 SSRF Guard（执行安全边界），
 * 但本身是 Hermes 侧的轻量元数据预览端点，不创建 SearchTask / ActionReceipt。
 * SSRF 拒绝事件通过 logger 记录（可被外部监控采集）。
 *
 * 安全约束（P0-4 修复）：
 * - 复用 @hermesclaw/openclaw-adapter 的 fetchWithSsrfGuard
 * - 初始 URL 字面值校验 + DNS 解析校验 + 重定向逐跳校验
 * - 拒绝时返回结构化 failureReason，不静默 fallback 到 { title: url }
 *
 * P3-3.2 修复(2026-07-17): URL 缓存接线。
 *   复用 SearchCacheEntry (cacheType="url_fetch") + lookupUrlFetchCache / writeUrlFetchCache。
 *   命中缓存直接返回 { title, description }, 跳过外部 HTTP 抓取;
 *   未命中则抓取后写入缓存 (TTL 按内容类型, default=6h)。
 *   fetch-meta 是无 workspace 上下文的公共预览端点, 使用固定 workspaceId="system"。
 */

import { createHash } from "node:crypto"
import { logger } from "@/lib/logger"
import { rateLimit } from "@/lib/rate-limit"
import { fetchWithSsrfGuard } from "@hermesclaw/openclaw-adapter"
import { lookupUrlFetchCache, writeUrlFetchCache } from "@/lib/server/search/search-cache"

export const runtime = "nodejs"

/** fetch-meta 是公共预览端点, 不属于任何 workspace, 使用固定标识 */
const FETCH_META_WORKSPACE_ID = "system"
const FETCH_META_ACCESS_MODE = "public-page"

export async function GET(request: Request) {
  const ip = request.headers.get("x-forwarded-for") || "unknown"
  if (!rateLimit(ip, 30, 60_000)) {
    return Response.json({ error: "请求过于频繁" }, { status: 429 })
  }

  const { searchParams } = new URL(request.url)
  const url = searchParams.get("url")
  if (!url) {
    return Response.json({ error: "缺少 url 参数" }, { status: 400 })
  }

  // P3-3.2: Step 0 — 查询 URL 缓存, 命中则直接返回 (跳过外部 HTTP 抓取)
  const forceRefresh = searchParams.get("refresh") === "1"
  try {
    const cacheResult = await lookupUrlFetchCache(
      FETCH_META_WORKSPACE_ID,
      url,
      FETCH_META_ACCESS_MODE,
      forceRefresh,
    )
    if (cacheResult.hit && cacheResult.entry) {
      // 缓存命中: 从 excerpt 解析回 title/description
      // excerpt 格式: JSON.stringify({ title, description })
      try {
        const cached = JSON.parse(cacheResult.entry.excerpt) as {
          title?: string
          description?: string
        }
        return Response.json({
          title: cached.title || undefined,
          description: cached.description || undefined,
          cacheHit: true,
        })
      } catch {
        // excerpt 解析失败 → 降级为正常抓取 (缓存数据可能损坏)
        logger.warn("[fetch-meta] 缓存 excerpt 解析失败, 降级为正常抓取", { url })
      }
    }
  } catch (err) {
    // 缓存查询失败不阻断主流程, 继续正常抓取
    logger.warn("[fetch-meta] URL 缓存查询失败", {
      url,
      error: err instanceof Error ? err.message : String(err),
    })
  }

  // Step 1: 调用带 SSRF 防护的 fetch（含初始URL/DNS/重定向逐跳校验）
  const fetchResult = await fetchWithSsrfGuard(url, {
    timeoutMs: 5_000,
    maxRedirects: 3,
    headers: {
      "User-Agent": "HermesClaw/1.0",
      Accept: "text/html",
    },
  })

  // Step 2: SSRF 拦截或网络失败 — 返回结构化错误，不静默 fallback
  if (!fetchResult.ok) {
    const { failureReason, detail, finalUrl, resolvedIp } = fetchResult

    // 审计日志（可被外部监控采集，不暴露给前端）
    logger.warn("[fetch-meta] SSRF 或网络拦截", {
      url,
      finalUrl,
      resolvedIp,
      failureReason,
      detail,
    })

    // 前端可见的结构化错误（不含内部 IP / 路径细节）
    const safeReason =
      failureReason === "ssrf_blocked"
        ? "URL 指向不安全的网络目标"
        : failureReason === "timeout"
          ? "抓取超时"
          : failureReason === "redirect_loop" || failureReason === "redirect_limit_exceeded"
            ? "重定向异常"
            : "抓取失败"

    return Response.json(
      {
        error: safeReason,
        failureReason, // 结构化原因，前端可据此区分 SSRF 拒绝与其他失败
      },
      { status: failureReason === "ssrf_blocked" ? 403 : 502 },
    )
  }

  // Step 3: 成功响应 — 解析 title 与 description
  const { response, finalUrl } = fetchResult
  if (!response.ok) {
    logger.warn("[fetch-meta] 上游返回非 2xx", {
      url,
      finalUrl,
      status: response.status,
    })
    return Response.json(
      { error: `上游返回 HTTP ${response.status}`, failureReason: "fetch_error" },
      { status: 502 },
    )
  }

  try {
    const html = await response.text()
    const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i)
    const title = titleMatch?.[1]?.trim() || undefined
    const descMatch = html.match(
      /<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i,
    )
    const description = descMatch?.[1]?.trim() || undefined

    // P3-3.2: 写入 URL 缓存 (异步, 不阻塞响应)
    // excerpt 存储 JSON.stringify({ title, description }) 以便缓存命中时还原
    const excerpt = JSON.stringify({ title, description })
    const contentHash = createHash("sha256").update(html.slice(0, 1000)).digest("hex").substring(0, 16)
    void writeUrlFetchCache({
      workspaceId: FETCH_META_WORKSPACE_ID,
      url,
      accessMode: FETCH_META_ACCESS_MODE,
      excerpt,
      contentHash,
      title: title ?? undefined,
      contentType: "default",
    }).catch((cacheErr) => {
      logger.warn("[fetch-meta] URL 缓存写入失败", {
        url,
        error: cacheErr instanceof Error ? cacheErr.message : String(cacheErr),
      })
    })

    return Response.json({ title, description })
  } catch (error) {
    logger.warn("[fetch-meta] 响应体解析失败", {
      url,
      finalUrl,
      error: error instanceof Error ? error.message : "未知错误",
    })
    return Response.json(
      { error: "响应体解析失败", failureReason: "parse_failed" },
      { status: 502 },
    )
  }
}
