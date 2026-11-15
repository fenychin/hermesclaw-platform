/**
 * Deep Research · Cancel（取消代理）
 *
 * 2026-11-03 遗留建议落地：此前前端「取消深度研究」仅关闭浏览器侧 EventSource，
 * Python research-service 的生产者任务会照常跑完全局预算——白烧搜索配额与
 * LLM tokens。本路由把取消请求代理到 Python /research/cancel，按 run_key
 * 终止生产者任务（CANCELLED 终态事件广播给所有订阅者）。
 *
 * 三域边界：Hermes 路由薄壳 —— RBAC + workspace 隔离 + fetch 代理，无业务逻辑。
 */

import { createRequire } from "node:module"
import { z } from "zod"
import { withRBAC } from "@/lib/server/api-handler"
import { errorResponse, successResponse } from "@/lib/api-utils"
import { env } from "@/lib/env"
import { logger } from "@/lib/logger"
import type { WorkspaceContext } from "@/lib/workspace"

export const dynamic = "force-dynamic"

const CancelSchema = z.object({
  /** 前端每次研究会话生成的运行键（use-deep-research-stream 单例持有） */
  run_key: z.string().trim().min(1).max(64),
})

// ─── noProxyDispatcher（与 research/stream/route.ts 同款：内网直连不走系统代理）───

type Dispatcher = {
  dispatch: (options: unknown, handler: unknown) => boolean
  close: () => Promise<void>
  destroy: () => Promise<void>
}

let _noProxyDispatcher: Dispatcher | undefined
function getNoProxyDispatcher(): Dispatcher | undefined {
  if (_noProxyDispatcher) return _noProxyDispatcher
  try {
    const nodeRequire = createRequire(import.meta.url)
    const undici = nodeRequire("undici")
    const { Agent: UndiciAgent } = undici
    _noProxyDispatcher = new UndiciAgent({ connections: 16, pipelining: 1 })
    return _noProxyDispatcher
  } catch {
    return undefined
  }
}

export const POST = withRBAC(async (request: Request, _ctx: WorkspaceContext) => {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return errorResponse("请求体必须是 JSON", 400)
  }
  const parsed = CancelSchema.safeParse(body)
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ")
    return errorResponse(`参数校验失败: ${detail}`, 400)
  }

  const upstreamUrl = new URL(`${env.researchServiceUrl}/research/cancel`)
  const dispatcher = getNoProxyDispatcher()
  try {
    const upstream = await fetch(upstreamUrl.toString(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ run_key: parsed.data.run_key }),
      signal: AbortSignal.timeout(10_000),
      ...(dispatcher ? { dispatcher } : {}),
    } as RequestInit & { dispatcher?: Dispatcher })

    if (!upstream.ok) {
      const errText = await upstream.text().catch(() => "")
      logger.warn("[research/cancel] Python service 返回错误", {
        status: upstream.status,
        body: errText.slice(0, 200),
      })
      // 404 = 运行不存在/已回收：对前端而言等同取消成功（幂等）
      if (upstream.status === 404) {
        return successResponse({ status: "already_finished" })
      }
      return errorResponse(`深度研究取消服务异常 (HTTP ${upstream.status})`, 502)
    }

    const data = (await upstream.json().catch(() => ({}))) as { status?: string }
    return successResponse({ status: data.status ?? "cancelling" })
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err)
    logger.error("[research/cancel] 无法连接深度研究服务", { errMsg })
    // 取消失败不阻塞前端本地取消（连接已关，研究终态事件无人消费即可）
    return errorResponse(`无法连接深度研究服务: ${errMsg}`, 502)
  }
}, "MEMBER")
