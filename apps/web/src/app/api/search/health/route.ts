/**
 * Search Health API — 搜索引擎健康检查端点
 *
 * 返回各搜索引擎的当前状态：
 * - Exa: 进程内被动健康检查状态（来自 exa-mcp-client）+ 可选主动探测
 * - 其他引擎: 静态可用性（基于环境配置）
 *
 * 只读端点，不影响任何搜索流程。
 *
 * 三域边界：apps/web 路由薄壳。
 */

import { successResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import {
  getExaHealthStatus,
  probeExaConnectivity,
} from "@/lib/server/search/exa-mcp-client"
import {
  getTinyfishHealthStatus,
  probeTinyfishConnectivity,
} from "@/lib/server/search/tinyfish-client"

export const dynamic = "force-dynamic"

export const GET = withRBAC<{ params: Promise<Record<string, string>> }>(
  async (request: Request, _ctx: WorkspaceContext) => {
    // 检查是否需要主动探测（?probe=true 时执行真实 Exa / TinyFish 调用）
    const url = new URL(request.url)
    const shouldProbe = url.searchParams.get("probe") === "true"

    const exaStatus = getExaHealthStatus()
    const tinyfishStatus = getTinyfishHealthStatus()

    // 主动探测模式：执行一次轻量调用验证连通性
    let probeResult: Awaited<ReturnType<typeof probeExaConnectivity>> | undefined
    let tinyfishProbe: Awaited<ReturnType<typeof probeTinyfishConnectivity>> | undefined
    if (shouldProbe) {
      probeResult = await probeExaConnectivity()
      tinyfishProbe = await probeTinyfishConnectivity()
    }

    return successResponse({
      timestamp: new Date().toISOString(),
      engines: {
        exa: {
          available: probeResult ? probeResult.ok : exaStatus.available,
          passiveStatus: {
            consecutiveFailures: exaStatus.consecutiveFailures,
            cooledDownUntil: exaStatus.cooledDownUntil,
            cooldownRemainingMs: exaStatus.cooldownRemainingMs,
          },
          ...(probeResult
            ? {
                probe: {
                  ok: probeResult.ok,
                  latencyMs: probeResult.latencyMs,
                  error: probeResult.error,
                },
              }
            : {}),
        },
        // 其他引擎为静态可用性（不做主动探测，避免消耗配额）
        bingRss: { available: true, note: "Bing RSS 抓取，免 Key 免代理" },
        baidu: { available: true, note: "百度搜索，免 Key 免代理" },
        duckduckgo: {
          available: false,
          note: "DuckDuckGo 在阿里云上海不可直连（被墙），需代理",
        },
        tinyfish: {
          available: tinyfishProbe ? tinyfishProbe.ok : tinyfishStatus.available,
          note: "TinyFish Search API（首选源），需 TINYFISH_API_KEY",
          passiveStatus: {
            consecutiveFailures: tinyfishStatus.consecutiveFailures,
            cooledDownUntil: tinyfishStatus.cooledDownUntil,
            cooldownRemainingMs: tinyfishStatus.cooldownRemainingMs,
          },
          ...(tinyfishProbe
            ? {
                probe: {
                  ok: tinyfishProbe.ok,
                  latencyMs: tinyfishProbe.latencyMs,
                  error: tinyfishProbe.error,
                },
              }
            : {}),
        },
        tavily: {
          available: Boolean(process.env.TAVILY_API_KEY),
          note: "Tavily 官方 API，需 TAVILY_API_KEY",
        },
      },
    })
  },
  "MEMBER",
)
