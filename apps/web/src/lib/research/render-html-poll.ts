/**
 * render-html 异步渲染客户端（2026-09-01「Failed to fetch」根因修复）
 *
 * 后端已从同步长请求改为「POST 启动后台 Job + GET 短轮询」。
 * 本 helper 封装 start → poll 循环，对 preview-stage 等调用方暴露一个 Promise<RenderHtmlResponse>。
 *
 * 设计要点：
 * - 每次请求都是短请求（秒级），彻底规避中间代理读超时掐连接导致的 "Failed to fetch"；
 * - 轮询得 not_found（进程重启等）→ 自动重新 POST 一次（服务端 in-flight 去重保证不双跑）；
 * - 支持 AbortSignal：组件卸载即停止轮询，不产生孤儿定时器；
 * - fetcher / sleep 可注入，便于单元测试。
 */

import type { RenderHtmlResponse } from "@orrix/agent-os/event-contracts"

export interface StartAndPollParams {
  synthesis: string
  topic: string
  sourceUrls: string[]
  model?: string
}

export interface PollDeps {
  fetcher?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  /** 轮询间隔，默认 3s */
  intervalMs?: number
  /** 总等待上限，默认 9 分钟（略大于服务端 Job 最坏预算 ~8 分钟） */
  maxWaitMs?: number
  /** 外部中止（组件卸载）：中止后停止轮询并抛出「已取消」 */
  signal?: AbortSignal
}

const DEFAULT_INTERVAL_MS = 3_000
const DEFAULT_MAX_WAIT_MS = 9 * 60_000

interface ApiEnvelope {
  success: boolean
  data?: unknown
  error?: string
}

async function postJson(
  fetcher: typeof fetch,
  url: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<ApiEnvelope> {
  const res = await fetcher(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  })
  return (await res.json().catch(() => ({ success: false, error: `HTTP ${res.status}` }))) as ApiEnvelope
}

async function getJson(
  fetcher: typeof fetch,
  url: string,
  signal?: AbortSignal,
): Promise<ApiEnvelope> {
  const res = await fetcher(url, { method: "GET", signal })
  return (await res.json().catch(() => ({ success: false, error: `HTTP ${res.status}` }))) as ApiEnvelope
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/**
 * 最终载荷形状校验（2026-09-01 'map' 崩溃防御）：任何一跳（旧服务端/缓存行/代理篡改）
 * 返回缺 sections/warnings 的载荷时，抛可读错误进「重试」UI，而非裸 TypeError。
 */
function assertRenderPayload(d: unknown): RenderHtmlResponse {
  if (
    d &&
    typeof d === "object" &&
    Array.isArray((d as { sections?: unknown }).sections) &&
    Array.isArray((d as { warnings?: unknown }).warnings)
  ) {
    return d as RenderHtmlResponse
  }
  throw new Error("服务端返回的 HTML 报告结构异常，请刷新页面后重试")
}

/** POST 启动响应：缓存命中 done，否则后台 Job 进行中 */
type StartState =
  | { status: "done"; data: RenderHtmlResponse }
  | { status: "running"; cacheKey: string }

/**
 * 启动 HTML 渲染并轮询至完成。成功 resolve RenderHtmlResponse；
 * 失败 / 超时 / 取消 reject Error（message 为面向用户展示的文案）。
 */
export async function startAndPollRenderHtml(
  params: StartAndPollParams,
  deps: PollDeps = {},
): Promise<RenderHtmlResponse> {
  const fetcher = deps.fetcher ?? fetch
  const sleep = deps.sleep ?? defaultSleep
  const intervalMs = deps.intervalMs ?? DEFAULT_INTERVAL_MS
  const maxWaitMs = deps.maxWaitMs ?? DEFAULT_MAX_WAIT_MS
  const signal = deps.signal

  const startRes = await postJson(fetcher, "/api/search/research/render-html", params, signal)
  if (!startRes.success || !startRes.data) {
    throw new Error(startRes.error || "HTML 报告生成请求失败")
  }
  let state = startRes.data as StartState
  if (state.status === "done") return assertRenderPayload(state.data)

  const deadline = Date.now() + maxWaitMs
  let restarted = false
  while (Date.now() < deadline) {
    await sleep(intervalMs)
    if (signal?.aborted) throw new Error("已取消")

    // 轮询期间的网络抖动（连接闪断等）不应中断等待——静默跳过，下一轮继续
    let pollRes: ApiEnvelope
    try {
      pollRes = await getJson(
        fetcher,
        `/api/search/research/render-html?key=${encodeURIComponent(state.cacheKey)}`,
        signal,
      )
    } catch {
      continue
    }
    if (!pollRes.success || !pollRes.data) continue // 非 JSON / HTTP 错误：下一轮继续

    const poll = pollRes.data as
      | { status: "running" }
      | { status: "done"; data: RenderHtmlResponse }
      | { status: "failed"; error: string }
      | { status: "not_found" }

    if (poll.status === "done") return assertRenderPayload(poll.data)
    if (poll.status === "failed") throw new Error(poll.error)
    if (poll.status === "not_found") {
      // 进程重启 / 注册表丢失：重新 POST 一次（服务端去重，不会双跑）
      if (restarted) throw new Error("HTML 报告生成任务丢失，请重试")
      restarted = true
      const retry = await postJson(fetcher, "/api/search/research/render-html", params, signal)
      if (!retry.success || !retry.data) throw new Error(retry.error || "HTML 报告生成请求失败")
      const retryState = retry.data as StartState
      if (retryState.status === "done") return assertRenderPayload(retryState.data)
      state = retryState
    }
  }
  throw new Error("HTML 报告生成超时，请稍后重试")
}
