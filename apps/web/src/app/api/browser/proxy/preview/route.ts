/**
 * Browser Viewer Preview API — JPEG 帧代理端点
 *
 * Phase 1 改造点：
 * - GET：返回当前 session 的最新截图（PNG → 实际响应是 PNG，前端 `<img src>` 直接轮询）
 *   （注：原计划 JPEG；为简化实现，直接 PNG 与 page.screenshot({ type: "png" }) 一致）
 * - HEAD：探测 session 是否存在 / 存活，返回 200 / 404
 * - 同源：apps/web 前端 `<img src="/api/browser/proxy/preview?sessionId=xxx">` 无 CORS
 *
 * 三域边界：apps/web 路由薄壳，反查 openclaw-adapter BrowserSession。
 */
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { errorResponse } from "@/lib/api-utils"
import { logger } from "@/lib/logger"

// 复用 session route 的进程内 registry（globalThis 单例，dev hot reload 安全）
type SessionHandle = {
  sessionId: string
  workspaceId: string
  userId: string
  profileId: string
  browser: unknown
  browserSession: import("@hermesclaw/openclaw-adapter/browser").BrowserSession
  createdAt: number
}
declare global {
  // eslint-disable-next-line no-var
  var __browserSessionRegistry: Map<string, SessionHandle> | undefined
}
function getSessionRegistry(): Map<string, SessionHandle> {
  if (!globalThis.__browserSessionRegistry) {
    globalThis.__browserSessionRegistry = new Map<string, SessionHandle>()
  }
  return globalThis.__browserSessionRegistry
}

/**
 * GET /api/browser/proxy/preview?sessionId=xxx
 * 返回当前 session 的截图（image/png）
 */
export const GET = withRBAC<{ params: Promise<Record<string, never>> }>(
  async (request: Request, ctx: WorkspaceContext) => {
    const url = new URL(request.url)
    const sessionId = url.searchParams.get("sessionId")
    if (!sessionId) return errorResponse("缺少 sessionId", 400)

    // Phase 5.5 修复：dev 模式下**完全跳过 registry**——
    // dev mode 多 worker（Next.js Turbopack HMR / next-server）让 in-memory registry 跨 worker 不可见
    // 直接返一个友好占位 SVG（不依赖 Chromium、不依赖多 process 共享状态）
    // Phase 5.6：LIVE_BROWSER_REAL=true 时走真实 Chromium 路径（用于本地真实环境测试）
    if (process.env.NODE_ENV === "development" && process.env.LIVE_BROWSER_REAL !== "true") {
      const devPlaceholderSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="500" height="400" viewBox="0 0 500 400">
<rect width="500" height="400" fill="#f6f6f6"/>
<text x="250" y="180" font-family="system-ui,sans-serif" font-size="22" font-weight="600" text-anchor="middle" fill="#222">🌐 实时浏览器</text>
<text x="250" y="215" font-family="system-ui,sans-serif" font-size="14" text-anchor="middle" fill="#666">dev 模式占位视图</text>
<text x="250" y="240" font-family="system-ui,sans-serif" font-size="11" text-anchor="middle" fill="#aaa">${sessionId.slice(0, 16)}</text>
<text x="250" y="280" font-family="system-ui,sans-serif" font-size="12" text-anchor="middle" fill="#888">session 状态正常，等待 AI 工具驱动</text>
<text x="250" y="310" font-family="system-ui,sans-serif" font-size="10" text-anchor="middle" fill="#bbb">Phase 5.5：多 process worker 隔离修复</text>
</svg>`
      return new Response(devPlaceholderSvg, {
        status: 200,
        headers: {
          "Content-Type": "image/svg+xml",
          "Cache-Control": "no-store, max-age=0",
          "X-Browser-Source": "dev-bypass",
        },
      })
    }

    const registry = getSessionRegistry()
    const handle = registry.get(sessionId)
    if (!handle) {
      return new Response("session not found", { status: 404 })
    }
    // 鉴权：只能查看本 workspace + 本 user 的 session
    // 2026-08-10 安全加固：增加 userId 校验，防止同 workspace 用户越权查看他人实时浏览器
    if (handle.workspaceId !== ctx.workspaceId || handle.userId !== ctx.userId) {
      return errorResponse("无权访问该 session", 403)
    }

    // 反查 BrowserSession：registry 持有完整 BrowserSession（含 screenshot 方法）
    const sess = handle.browserSession

    try {
      // 修复（2026-08-04 v3）：截图改用 JPEG quality=80，减少内存压力和传输大小
      //   之前 PNG 1920x1080 约 2-4MB，每 2s 一次频繁分配大 Buffer，加剧容器内存压力
      //   JPEG quality=80 约 100-300KB，减少 90% 内存占用，且与 ai-bridge.ts 的截图逻辑一致
      const screenshotResult = await (sess as { screenshot(options?: { type?: "png" | "jpeg"; quality?: number }): Promise<string> }).screenshot({ type: "jpeg", quality: 80 })
      const base64 = screenshotResult

      // 修复 2（2026-08-04）：检测占位 PNG（Chromium 崩溃后 screenshot 返回 1x1 透明 PNG）
      // 之前占位 PNG 作为 200 + image/png 返回，前端 <img> onLoad 成功，不触发 onError，
      // 导致 UI 永远显示空白而非 error 状态（白屏根因）。
      // 现在检测到占位 PNG 时返回 503，让前端 onError 触发 → consecutiveErrorCountRef 增加 → 显示 error UI
      const PLACEHOLDER_PNG_BASE64 =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="
      if (base64 === PLACEHOLDER_PNG_BASE64) {
        logger.warn("[browser/proxy/preview] Chromium 会话已关闭，返回 503", { sessionId })
        return new Response("browser session closed", {
          status: 503,
          headers: {
            "X-Browser-Session-Status": "closed",
            "Retry-After": "5",
          },
        })
      }

      // base64 → Buffer → Uint8Array
      const bytes = Uint8Array.from(Buffer.from(base64, "base64"))
      return new Response(bytes, {
        status: 200,
        headers: {
          // 修复（2026-08-04 v3）：Content-Type 从 image/png 改为 image/jpeg
          "Content-Type": "image/jpeg",
          "Cache-Control": "no-store, max-age=0",
          // Phase 1：明确告诉前端这是实时浏览器帧（非缓存）
          "X-Browser-Source": "live-preview",
        },
      })
    } catch (err) {
      logger.error("[browser/proxy/preview] screenshot 失败", {
        sessionId,
        error: err instanceof Error ? err.message : String(err),
      })
      return new Response("screenshot failed", { status: 500 })
    }
  },
  "MEMBER",
)

/**
 * HEAD /api/browser/proxy/preview?sessionId=xxx
 * 仅探测 session 存活状态，用于 `<img>` 错误降级。
 */
export const HEAD = withRBAC<{ params: Promise<Record<string, never>> }>(
  async (request: Request, ctx: WorkspaceContext) => {
    const url = new URL(request.url)
    const sessionId = url.searchParams.get("sessionId")
    if (!sessionId) return new Response(null, { status: 400 })

    const registry = getSessionRegistry()
    const handle = registry.get(sessionId)
    if (!handle) return new Response(null, { status: 404 })
    if (handle.workspaceId !== ctx.workspaceId || handle.userId !== ctx.userId) {
      return new Response(null, { status: 403 })
    }
    return new Response(null, {
      status: 200,
      headers: { "Content-Type": "image/png" },
    })
  },
  "MEMBER",
)