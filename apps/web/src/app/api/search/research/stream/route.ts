/**
 * Deep Research · Stage 3: Stream（SSE 代理）
 *
 * 功能：把前端 EventSource 的 GET 请求代理到 Python research-service /research/stream SSE 端点。
 *
 * 2026-09-01 稳定性重构（动态 harness，根治「10 分钟转圈」）：
 * - 移除 AbortSignal.timeout(300_000) 墙钟硬切：原实现只要连接满 5 分钟就把活跃 SSE 管道
 *   一刀切断 → 浏览器 EventSource 自动重连 → Python 从头重跑研究 → 又 5 分钟再切 →
 *   无限循环烧搜索配额，前端表现为永久转圈。
 * - 改为「空闲超时」：仅当上游连续 90s 无任何字节才切断。Python 侧每 20s 发 ping 心跳帧，
 *   即使 aggregator 长时间静默也能保活；真死流 90s 内必被回收。
 * - 透传 Last-Event-ID：浏览器自动重连时携带最后事件序号 → Python 运行注册表回放缓冲事件
 *   后续流（断线续传，研究绝不重跑）。
 * - 客户端断开传播：request.signal abort → 立即中止上游 fetch，不烧搜索配额。
 * - 任何形式的流中断（EOF/空闲/异常）都由 EventSource 自动重连续传自愈，不再要求完美连接。
 *
 * 三域边界：
 * - Hermes 路由薄壳：RBAC + workspace 隔离 + fetch 代理
 * - 不做协议转换：保证 Python service 输出的事件（含 id:/ping 帧）原样到达前端
 */

import { createRequire } from "node:module"
import { z } from "zod"
import { withRBAC } from "@/lib/server/api-handler"
import { errorResponse } from "@/lib/api-utils"
import { env } from "@/lib/env"
import { logger } from "@/lib/logger"
import type { WorkspaceContext } from "@/lib/workspace"
import { createResearchSseFilter } from "@/app/api/search/_lib/confidential-research-guard"

export const dynamic = "force-dynamic"

// 路由最大执行时长（秒）。平台层兜底上限：即使被平台强制切断，EventSource 也会
// 携带 Last-Event-ID 自动重连并从 Python 运行注册表续传，不再是致命中断。
// 2026-11-04：与研究全局预算（RESEARCH_TIMEOUT_SECONDS=900）对齐——330 时平台
// 托管部署下每 5.5 分钟必然重连一次（续传可自愈但徒增抖动），直接对齐消除无效循环。
export const maxDuration = 900;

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
  /** 2026-09-01 断线续传：前端为每次研究会话生成的运行键（重连复用同一键 → 续传不重跑） */
  run_key: z.string().max(64).optional(),
  /**
   * 2026-11-03 挂载技能透传：用户在 + 菜单勾选的插件/技能 ID（逗号分隔）。
   * 代理在本服务端解析 SKILL.md 摘要 → custom_prompt 注入 Python aggregator，
   * 让深度研究报告遵循用户挂载技能的结构/视角/风格（此前深研路径完全丢弃挂载技能）。
   */
  skill_ids: z.string().max(2000).optional(),
})

/** custom_prompt 总长上限：技能指引只是风格约束，报告正文仍由研究资料驱动 */
const CUSTOM_PROMPT_MAX_CHARS = 2400
const SKILL_MD_PER_SKILL_CAP = 1200

/** 把挂载技能解析为 aggregator 风格指引文本（workspace 隔离 + active 校验，失败返回 null 不阻断） */
async function resolveSkillPrompt(skillIds: string[], workspaceId: string): Promise<string | null> {
  if (skillIds.length === 0) return null
  try {
    const { prisma } = await import("@/lib/prisma")
    const skills = await prisma.skill.findMany({
      where: { workspaceId, id: { in: skillIds }, status: "active" },
      select: { name: true, skillMdContent: true, description: true },
    })
    if (skills.length === 0) return null
    const parts = skills.map((s) => {
      const body = (s.skillMdContent?.trim() || s.description || "").slice(0, SKILL_MD_PER_SKILL_CAP)
      return `### ${s.name}\n${body}`
    })
    const joined = parts.join("\n\n")
    return joined.length > CUSTOM_PROMPT_MAX_CHARS ? joined.slice(0, CUSTOM_PROMPT_MAX_CHARS) : joined
  } catch (err) {
    logger.warn("[research/stream] 挂载技能解析失败（忽略技能指引继续研究）", {
      workspaceId,
      error: err instanceof Error ? err.message : String(err),
    })
    return null
  }
}

// 空闲超时：上游连续无字节的容忍上限。必须大于 Python 心跳间隔（20s），
// 否则正常心跳间隙会被误杀。
const UPSTREAM_IDLE_TIMEOUT_MS = 90_000
// 建连超时：上游响应头未在时限内到达（服务挂/网络不通）
const UPSTREAM_CONNECT_TIMEOUT_MS = 30_000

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
    // 动态加载 undici（避免与 undici-types 冲突），与 deep-research/route.ts 相同模式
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
  async (request: Request, ctx: WorkspaceContext) => {
    const url = new URL(request.url)
    const queryParsed = StreamQuerySchema.safeParse(Object.fromEntries(url.searchParams))
    if (!queryParsed.success) {
      const detail = queryParsed.error.issues
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("; ")
      return errorResponse(`查询参数校验失败: ${detail}`, 400)
    }

    const { topic, answers, plan_id, industry_id, language, model, run_key, skill_ids } = queryParsed.data

    // 挂载技能 → aggregator 风格指引（服务端解析，前端只传 ID；失败静默忽略不阻断研究）
    const customPrompt = await resolveSkillPrompt(
      (skill_ids ?? "").split(",").map((s) => s.trim()).filter(Boolean),
      ctx.workspaceId,
    )

    // 构造上游 URL（research_service_url/research/stream?topic=...）
    const upstreamUrl = new URL(`${env.researchServiceUrl}/research/stream`)
    upstreamUrl.searchParams.set("topic", topic)
    upstreamUrl.searchParams.set("answers", answers)
    if (plan_id) upstreamUrl.searchParams.set("plan_id", plan_id)
    if (industry_id) upstreamUrl.searchParams.set("industry_id", industry_id)
    if (language) upstreamUrl.searchParams.set("language", language)
    if (model) upstreamUrl.searchParams.set("model", model)
    if (run_key) upstreamUrl.searchParams.set("run_key", run_key)
    if (customPrompt) upstreamUrl.searchParams.set("custom_prompt", customPrompt)

    // Last-Event-ID：浏览器 EventSource 断线自动重连时携带最后收到的事件 id，
    // 必须透传到 Python service 才能命中运行注册表续传（不透传 = 每次重连都重跑）。
    const lastEventId = request.headers.get("last-event-id")

    // 统一 abort 控制：空闲超时 / 建连超时 / 客户端断开 三源合一
    const abortController = new AbortController()
    let abortReason: "idle" | "connect" | "client" | null = null
    if (request.signal.aborted) {
      abortReason = "client"
      abortController.abort()
    } else {
      request.signal.addEventListener(
        "abort",
        () => {
          abortReason = "client"
          abortController.abort()
        },
        { once: true },
      )
    }

    const dispatcher = getNoProxyDispatcher()
    let upstream: Response
    try {
      const connectTimer = setTimeout(() => {
        if (!abortReason) abortReason = "connect"
        abortController.abort()
      }, UPSTREAM_CONNECT_TIMEOUT_MS)
      try {
        upstream = await fetch(upstreamUrl.toString(), {
          method: "GET",
          headers: {
            Accept: "text/event-stream",
            "Cache-Control": "no-cache",
            ...(lastEventId ? { "Last-Event-ID": lastEventId } : {}),
          },
          signal: abortController.signal,
          ...(dispatcher ? { dispatcher } : {}),
        } as RequestInit & { dispatcher?: Dispatcher })
      } finally {
        clearTimeout(connectTimer)
      }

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
      // TS 流分析不追踪回调内赋值：abortReason 在主流程被收窄为 "client" | null，
      // 直接比较 "connect" 会误报 TS2367；先断言回声明域再比较
      const reason = abortReason as "idle" | "connect" | "client" | null
      logger.error("[research/stream] 上游连接失败", { errMsg, reason })
      if (reason === "connect") {
        return errorResponse("深度研究连接超时，请稍后重试", 504)
      }
      return errorResponse(`无法连接深度研究服务: ${errMsg}`, 502)
    }

    if (!upstream.body) {
      return errorResponse("深度研究服务返回空响应体", 502)
    }

    // ─── 空闲超时读泵：替代原「直接 pipe + 墙钟硬切」─────────────────
    // 逐块读取上游并转发；每次收到字节就重置空闲计时器。上游 90s 无字节
    // （且 Python 心跳也失效，说明管道真死了）才 abort，收尾关闭流 ——
    // 浏览器 EventSource 随即自动重连并携带 Last-Event-ID 续传。
    const reader = upstream.body.getReader()
    let idleTimer: ReturnType<typeof setTimeout> | null = null
    const armIdle = () => {
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = setTimeout(() => {
        if (!abortReason) abortReason = "idle"
        abortController.abort()
      }, UPSTREAM_IDLE_TIMEOUT_MS)
    }
    const disarmIdle = () => {
      if (idleTimer) {
        clearTimeout(idleTimer)
        idleTimer = null
      }
    }
    request.signal.addEventListener("abort", disarmIdle, { once: true })

    // §6.7.3-2 输出机密防护：帧级过滤器 + UTF-8 解码器（stream 模式防多字节截断）
    const sseFilter = createResearchSseFilter({ workspaceId: ctx.workspaceId })
    const decoder = new TextDecoder()
    const encoder = new TextEncoder()

    const bodyStream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          armIdle()
          const { done, value } = await reader.read()
          disarmIdle()
          if (done) {
            // §6.7.3-2（2026-11-12）：收尾残余帧也过过滤层后清空
            const tail = sseFilter("", true)
            if (tail) controller.enqueue(encoder.encode(tail))
            controller.close()
            return
          }
          if (value) {
            // §6.7.3-2（2026-11-12 复核）：帧级机密防护——aggregator_done.synthesis
            // 命中即重写为统一拒绝话术并审计；其余帧（含 id:/ping）原样透传，
            // Last-Event-ID 续传协议不变。decoder 用 stream 模式保证 UTF-8 多字节边界安全。
            const text = decoder.decode(value, { stream: true })
            const filtered = sseFilter(text, false)
            if (filtered) controller.enqueue(encoder.encode(filtered))
          }
        } catch (err) {
          disarmIdle()
          const errMsg = err instanceof Error ? err.message : String(err)
          if (abortReason === "client") {
            logger.info("[research/stream] 客户端断开，中止上游", { errMsg })
          } else if (abortReason === "idle") {
            logger.warn("[research/stream] 上游空闲超时，关闭流等待客户端重连续传", { errMsg })
          } else {
            logger.error("[research/stream] 上游读取异常，关闭流", { errMsg })
          }
          // 正常 close（而非 error）：让浏览器 EventSource 走标准「连接关闭 →
          // 自动重连（携带 Last-Event-ID）」路径，由 Python 注册表续传自愈
          try {
            controller.close()
          } catch {
            /* 消费端已取消，忽略 */
          }
        }
      },
      cancel() {
        disarmIdle()
        if (!abortReason) abortReason = "client"
        abortController.abort()
      },
    })

    // 透传上游字节流（含 id:/ping 帧）到浏览器 EventSource
    return new Response(bodyStream, {
      status: upstream.status,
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
