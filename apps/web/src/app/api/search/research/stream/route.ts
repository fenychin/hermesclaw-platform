/**
 * Deep Research · Stage 3: Stream（SSE 代理）
 *
 * 功能：把前端 EventSource 的 GET 请求代理到 Python research-service /research/stream SSE 端点，
 *      直接 pipe body 透传字节流。
 *
 * 设计选择（替代原 plan §1.3 的服务端解析方案）：
 * - 不在 Next.js 路由层解析 SSE 协议：Python service 输出的 `data: {"event":"...", ...}\n\n` 格式
 *   与前端 EventSource.onmessage 协议天然兼容，直接 fetch + pipe body 即可
 * - 避免在 Node.js 路由层维护 SSE 解析状态机（CLAUDE.md §11.7 反模式 1）
 * - Python 端应用 noProxyDispatcher 直连（绕过 HTTP_PROXY 环境变量）
 *
 * 三域边界：
 * - Hermes 路由薄壳：RBAC + workspace 隔离 + fetch 代理
 * - 不做协议转换：保证 Python service 输出的事件原样到达前端
 */

import { z } from "zod"
import { withRBAC } from "@/lib/server/api-handler"
import { errorResponse } from "@/lib/api-utils"
import { env } from "@/lib/env"
import { logger } from "@/lib/logger"
import type { WorkspaceContext } from "@/lib/workspace"

export const dynamic = "force-dynamic"

// ─── 防御性参数校验（GET query 参数） ──────────────────────────────

const StreamQuerySchema = z.object({
  topic: z.string().trim().min(1).max(500),
  /** JSON-stringified ClarifyAnswer[]（可空：用户跳过 clarify 时为空数组） */
  answers: z.string().default("[]"),
  /** 方案 ID（plan 阶段生成；可空：用户跳过 plan 时为空） */
  plan_id: z.string().max(64).optional(),
  /** 行业 ID（透传到 Python service） */
  industry_id: z.string().max(64).optional(),
  /** 语言 */
  language: z.string().max(10).optional(),
  /** 2026-08-31 Phase 1 模型透传：前端选中的研究模型（apiModelId，Python 端 DeepSeek 兜底） */
  model: z.string().max(120).optional(),
})

// ─── noProxyDispatcher（复用 deep-research/route.ts 的实现模式） ────

type Dispatcher = {
  dispatch: (options: unknown, handler: unknown) => boolean
  close: () => Promise<void>
  destroy: () => Promise<void>
}

let _noProxyDispatcher: Dispatcher | undefined
function getNoProxyDispatcher(): Dispatcher | undefined {
  if (_noProxyDispatcher) return _noProxyDispatcher
  try {
    // 动态 require undici，避免与 undici-types 冲突

    const { createRequire } = require("node:module") as typeof import("node:module")
    const nodeRequire = createRequire(import.meta.url)
    const undici = nodeRequire("undici")
    const { Agent: UndiciAgent } = undici
    _noProxyDispatcher = new UndiciAgent({
      connections: 16,
      pipelining: 1, // SSE 不适合 pipeline
    })
    return _noProxyDispatcher
  } catch {
    return undefined
  }
}

export const GET = withRBAC<{ params: Promise<Record<string, string>> }>(
  async (request: Request, _ctx: WorkspaceContext) => {
    const url = new URL(request.url)
    const queryParsed = StreamQuerySchema.safeParse(Object.fromEntries(url.searchParams))
    if (!queryParsed.success) {
      const detail = queryParsed.error.issues
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("; ")
      return errorResponse(`查询参数校验失败: ${detail}`, 400)
    }

    const { topic, answers, plan_id, industry_id, language, model } = queryParsed.data

    // 构造上游 URL（research_service_url/research/stream?topic=...）
    const upstreamUrl = new URL(`${env.researchServiceUrl}/research/stream`)
    upstreamUrl.searchParams.set("topic", topic)
    upstreamUrl.searchParams.set("answers", answers)
    if (plan_id) upstreamUrl.searchParams.set("plan_id", plan_id)
    if (industry_id) upstreamUrl.searchParams.set("industry_id", industry_id)
    if (language) upstreamUrl.searchParams.set("language", language)
    if (model) upstreamUrl.searchParams.set("model", model)

    const dispatcher = getNoProxyDispatcher()
    let upstream: Response
    try {
      upstream = await fetch(upstreamUrl.toString(), {
        method: "GET",
        headers: {
          Accept: "text/event-stream",
          "Cache-Control": "no-cache",
        },
        // 5 分钟硬上限（Python service 同步段最坏场景）
        signal: AbortSignal.timeout(300_000),
        ...(dispatcher ? { dispatcher } : {}),
      } as RequestInit & { dispatcher?: Dispatcher })

      if (!upstream.ok) {
        const errText = await upstream.text().catch(() => "")
        logger.error("[research/stream] Python service 返回错误", {
          status: upstream.status,
          body: errText.slice(0, 300),
        })
        return errorResponse(
          `深度研究服务异常 (HTTP ${upstream.status})`,
          upstream.status >= 400 && upstream.status < 500 ? 400 : 502,
        )
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err)
      logger.error("[research/stream] 上游连接失败", { errMsg })
      if (err instanceof Error && err.name === "TimeoutError") {
        return errorResponse("深度研究连接超时，请稍后重试", 504)
      }
      return errorResponse(`无法连接深度研究服务: ${errMsg}`, 502)
    }

    // ★ 关键：直接 pipe 上游 ReadableStream 到客户端响应（零拷贝）
    // upstream.body 是 ReadableStream<Uint8Array>，透传给浏览器 EventSource 消费
    return new Response(upstream.body, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        // 关键：禁用 Nginx 等代理缓冲，否则客户端 EventSource 看不到中间进度
        "X-Accel-Buffering": "no",
      },
    })
  },
  "MEMBER",
)
