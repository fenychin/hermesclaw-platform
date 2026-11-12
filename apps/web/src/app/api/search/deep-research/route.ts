/**
 * Deep Research API — 深度研究端点（Phase R 重构）
 *
 * Phase R 决议（2026-07-21）：放弃自研深度研究引擎，
 * 改为代理到 GPT Researcher Python 子服务（apps/research-service）。
 *
 * 架构边界（三域架构）：
 *   apps/web（前端 + 路由薄壳） ──HTTP──> apps/research-service（Python 适配层）
 *                                          └─ GPT Researcher（planner + execution agents）
 *
 * 职责：
 * 1. 接收前端 deep_research 请求
 * 2. RBAC 校验（保持原有的 workspace 隔离）
 * 3. 透传到 RESEARCH_SERVICE_URL/research
 * 4. 把 Python 服务的响应转换为前端期望的格式
 *
 * 移除的能力（自研路线产物，不再使用）：
 * - executeDeepResearch 自研引擎调用
 * - multiSearch 10 引擎聚合（GPT Researcher 内部有 DuckDuckGo）
 * - 社交媒体抓取（7 平台）
 * - evidence-reviewer 证据评审
 * - 连接器数据源（用户要求"先用其中一个，连接器暂不启用"）
 *
 * 保留的能力：
 * - RBAC 工作空间隔离
 * - 请求参数校验
 * - 错误兜底
 */

import { z } from "zod"
import { createRequire } from "node:module"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import { env } from "@/lib/env"
import type { WorkspaceContext } from "@/lib/workspace"
import { guardResearchSynthesis } from "@/app/api/search/_lib/confidential-research-guard"

// ─── 代理隔离：Next.js 路由层到 Python 子服务的内部调用强制直连 ───────────
// 背景：系统环境变量可能设置了 HTTP_PROXY=http://127.0.0.1:10808，
//       指向本地代理软件，代理未运行时所有 upstream fetch 会立即失败
//       （ECONNREFUSED）。由于 localhost 直连走环回网卡完全可靠，
//       这里为 internal fetch 构造 custom dispatcher，强制 no proxy。

// undici Dispatcher 的最小类型定义（避免引入 undici-types 依赖）
// undici 在 Node.js 18+ 内置，通过 require("undici") 动态加载
type Dispatcher = {
  dispatch: (options: unknown, handler: unknown) => boolean
  close: () => Promise<void>
  destroy: () => Promise<void>
}

let _noProxyDispatcher: Dispatcher | undefined
function getNoProxyDispatcher(): Dispatcher | undefined {
  if (_noProxyDispatcher) return _noProxyDispatcher
  // Node.js 22+ 的 fetch 通过 undici dispatcher 控制代理。
  // 创建一个显式不走代理的 dispatcher：仅影响"调用处 fetch 传入 dispatcher"。
  try {
    // 动态 require undici，避免与 undici-types 冲突
     
    const nodeRequire = createRequire(import.meta.url)
    const undici = nodeRequire("undici")
    const { Agent: UndiciAgent } = undici
    // 不带 ProxyAgent 配置的 Agent 等价于直连
    _noProxyDispatcher = new UndiciAgent({
      connections: 64,
      pipelining: 10,
    })
    return _noProxyDispatcher
  } catch (e) {
    // undici 加载失败走系统默认 fetch
    return undefined
  }
}

/**
 * Next.js 路由最大执行时长（秒）。
 * GPT Researcher 深度研究可能运行 3-5 分钟，默认 330s（5.5 分钟），
 * 与上游 Python 服务的调用超时对齐（env.researchServiceTimeoutMs 默认 330_000ms），
 * 避免 Next.js 平台层提前终止请求。
 * 注意：段配置导出必须是可静态分析的字面量，不能引用运行时 env。
 * 本地 dev 不强制，但 Vercel/生产部署会读取此声明。
 */
export const maxDuration = 330;

// ── T-R4: 进程级信号量 —— 限制对 Python research-service 的并发调用 ──
// Python 服务为重资源（planner + 多 execution agents），并发过高会拖垮链路。
// 上限来自 env.researchServiceMaxConcurrency（默认 2）。
let researchActive = 0;
const researchWaiters: Array<() => void> = [];

async function acquireResearchSlot(): Promise<void> {
  if (researchActive < env.researchServiceMaxConcurrency) {
    researchActive++;
    return;
  }
  await new Promise<void>((resolve) => researchWaiters.push(resolve));
  researchActive++;
}

function releaseResearchSlot(): void {
  const next = researchWaiters.shift();
  if (next) {
    // 直接把名额移交下一个等待者，计数不回退
    next();
  } else {
    researchActive--;
  }
}

const DeepResearchSchema = z.object({
  query: z.string().min(1, "query 不能为空"),
  /**
   * Phase R: maxIterations 参数保留兼容性，但不再用于自研引擎。
   * GPT Researcher 内部自主决定迭代次数（planner + execution agents）。
   */
  maxIterations: z.number().int().min(1).max(10).optional(),
  /**
   * 时间范围（天数），保留兼容性，当前未透传到 GPT Researcher。
   */
  days: z.number().int().min(1).max(30).optional(),
  /**
   * Phase R: 连接器 ID 列表（保留字段，当前不透传到 Python 服务）。
   * 用户明确要求"先用其中一个（URL 数据源），连接器暂不启用"。
   * 字段保留是为了前端 API 契约兼容，未来启用连接器时再透传。
   */
  connectorIds: z.array(z.string()).optional(),
  /**
   * 报告类型覆盖（可选）：research_report / detailed_report / outline
   */
  reportType: z.enum(["research_report", "detailed_report", "outline"]).optional(),
  /**
   * 报告语言覆盖（可选）：如 zh-CN / en，空=跟随查询内容
   */
  language: z.string().max(10).optional(),
  /**
   * 2026-08-31 Phase 1 模型透传：前端选中的研究模型（apiModelId）。
   * 透传到 Python 研究服务，未匹配 provider 或 key 缺失时服务端回退 DeepSeek。
   */
  model: z.string().max(120).optional(),
})

/**
 * GPT Researcher Python 子服务响应类型。
 * 对应 apps/research-service/main.py 中的 ResearchResponse。
 */
interface ResearchServiceResponse {
  topic: string
  synthesis: string
  source_urls: string[]
  costs: Record<string, unknown>
  total_duration_ms: number
  mode: string
  degraded: boolean
  error: string | null
}

export const POST = withRBAC<{ params: Promise<Record<string, string>> }>(
  async (request: Request, _ctx: WorkspaceContext) => {
    const rawBody = await request.json().catch(() => null)
    if (!rawBody) return errorResponse("请求体无效", 400)
    const parsed = DeepResearchSchema.safeParse(rawBody)
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("; ")
      return errorResponse(`参数校验失败: ${detail}`, 400)
    }

    const { query, reportType, language, model } = parsed.data
    const serviceUrl = env.researchServiceUrl

    // T-R4: 获取信号量名额（releaseOnce 保证任一路径恰好释放一次）
    await acquireResearchSlot()
    let released = false
    const releaseOnce = () => {
      if (!released) {
        released = true
        releaseResearchSlot()
      }
    }

    try {
      // Phase R: 代理到 GPT Researcher Python 子服务
      // dispatcher: 不走任何代理（绕过 HTTP_PROXY 环境变量），内部环回直连
      const noProxyDispatcher = getNoProxyDispatcher()
      const upstreamRes = await fetch(`${serviceUrl}/research`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query,
          ...(reportType ? { report_type: reportType } : {}),
          ...(language ? { language } : {}),
          ...(model ? { model } : {}),
        }),
        // 超时保护（GPT Researcher 可能运行 3-5 分钟；T-R4 统一走 env 配置）
        signal: AbortSignal.timeout(env.researchServiceTimeoutMs),
        ...(noProxyDispatcher ? { dispatcher: noProxyDispatcher } : {}),
      } as RequestInit & { dispatcher?: Dispatcher })

      if (!upstreamRes.ok) {
        const errText = await upstreamRes.text().catch(() => "")
        releaseOnce()
        logger.error("[search/deep-research] Python 服务返回错误", {
          status: upstreamRes.status,
          statusText: upstreamRes.statusText,
          body: errText.substring(0, 500),
          serviceUrl,
        })
        return errorResponse(
          `深度研究服务异常 (HTTP ${upstreamRes.status})`,
          upstreamRes.status >= 400 && upstreamRes.status < 500 ? 400 : 502,
        )
      }

      const data = (await upstreamRes.json()) as ResearchServiceResponse
      releaseOnce()

      // 把 Python 服务的响应转换为前端期望的格式
      // 前端 project-chat.tsx 消费 synthesis / sourceUrls / totalRounds / mode
      return successResponse({
        topic: data.topic,
        // GPT Researcher 的 synthesis 已经是完整的 Markdown 长篇报告
        // §6.7.3-2（2026-11-12 复核）：出口过机密防护过滤层，命中即替换并审计
        synthesis: guardResearchSynthesis(data.synthesis, { workspaceId: _ctx.workspaceId, channel: "deep_research_json" }),
        sourceUrls: data.source_urls,
        totalDurationMs: data.total_duration_ms,
        mode: data.mode,
        // Phase R: GPT Researcher 内部自主决定迭代轮次，前端展示用
        totalRounds: 1,
        rounds: [
          {
            round: 1,
            queries: [query],
            findings: [],
            durationMs: data.total_duration_ms,
          },
        ],
        // Phase R: 不再使用连接器与社交媒体（自研路线产物）
        connectorSources: [],
        socialMediaStats: [],
        // Phase R: 透传成本信息（供未来审计展示）
        costs: data.costs,
        degraded: data.degraded,
      })
    } catch (err) {
      releaseOnce()
      const errMsg = err instanceof Error ? err.message : String(err)
      logger.error("[search/deep-research] 深度研究失败", {
        error: errMsg,
        serviceUrl,
      })

      // 区分超时与其他错误
      if (err instanceof Error && err.name === "TimeoutError") {
        return errorResponse(
          `深度研究超时（超过 ${Math.round(env.researchServiceTimeoutMs / 1000)}s）`,
          504,
        )
      }
      // Python 服务不可达
      if (err instanceof Error && err.cause instanceof Error) {
        return errorResponse(
          `无法连接深度研究服务 (${serviceUrl}): ${err.cause.message}`,
          502,
        )
      }
      return errorResponse("深度研究执行失败", 500)
    }
  },
  "MEMBER",
)
