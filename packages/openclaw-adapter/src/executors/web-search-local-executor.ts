/**
 * P1.2b-v3: web-search LocalExecutor —— OpenClaw 边界内的 Tavily 执行器。
 *
 * 三域归属：OpenClaw（执行层）。本模块是 searchWeb/Tavily 与 ExecutionAdapter
 * 之间的桥接，将 searchWeb 封装为 LocalExecutor 注入 createOpenClawAdapter。
 *
 * 责任边界（严格遵守）：
 *  - 仅消费 dispatch 传入的 TaskEnvelope，不重新创建 TaskEnvelope
 *  - 仅调用本包内的 searchWeb 函数
 *  - 返回 OpenClawTaskResult（既有契约，不新增 schema）
 *  - 失败时返回 status='failure' + error 字段，不抛异常
 *    （让 dispatch 走 run.failed 路径，避免异常传播破坏 Fail Closed 语义）
 *
 * 非目标（属于 Hermes 控制层，不在本模块）：
 *  - TaskEnvelope 创建（→ Hermes dispatchTaskFromChat）
 *  - ActionReceipt 持久化（→ Hermes caller）
 *  - WorkflowRun 终态更新（→ Hermes caller）
 *  - ExecutionSummary 持久化（→ Hermes caller）
 *
 * 执行模式（CHAT-P1.2b-v3 修订）：
 *  - OPENCLAW_WEB_SEARCH_MODE="mock"：走 webSearchLocalExecutor（测试/未配置 Tavily 时）
 *  - OPENCLAW_WEB_SEARCH_MODE="real" 或未设置：走真实 HTTP gateway（生产路径）
 *  - "real" 模式下 HTTP 不可达时 fail closed，不再隐式降级
 *
 * 对应计划：CHAT-P1.2b v3 · search.deliverable 真实执行闭环。
 */
import type { TaskEnvelope } from "@hermesclaw/event-contracts"
import type { OpenClawTaskResult, OpenClawAdapterConfig } from "../types"
import type { ExecutionAdapter, LocalExecutor } from "../executor"
import { createOpenClawAdapter } from "../executor"
import {
  searchWeb,
  isTavilyAvailable,
  type TavilySearchResult,
} from "../web-search"

/**
 * web-search 执行模式。
 *  - "mock"：通过 webSearchLocalExecutor 调用 searchWeb（OpenClaw 内置 connector）
 *  - "real"：通过 HTTP gateway 调用真实 OpenClaw REST API
 */
export type WebSearchExecutionMode = "mock" | "real"

/**
 * web-search 执行模式常量集合（供外部枚举校验）。
 */
export const WEB_SEARCH_EXECUTION_MODES = ["mock", "real"] as const

/**
 * 读取当前 web-search 执行模式。
 *
 * 优先级：
 *  1. 显式传入的 mode 参数
 *  2. process.env.OPENCLAW_WEB_SEARCH_MODE
 *  3. 默认 "real"（生产路径）
 *
 * 非法值统一降级为 "real"（fail closed，避免误进入 mock 模式）。
 */
export function getWebSearchExecutionMode(
  modeOverride?: string,
): WebSearchExecutionMode {
  const raw = (modeOverride ?? process.env.OPENCLAW_WEB_SEARCH_MODE ?? "real").toLowerCase()
  return raw === "mock" ? "mock" : "real"
}

/**
 * web-search LocalExecutor 实现。
 *
 * 从 envelope.input 解析 query 与可选 maxResults，调用 searchWeb 执行真实 Tavily 搜索。
 * 成功：返回 { status: 'succeeded', outputs: { results, answer, resultCount } }
 * 失败：返回 { status: 'failure', error: <reason> }（不抛异常）
 *
 * 失败分类：
 *  - tavily_not_configured: TAVILY_API_KEY 未配置
 *  - tavily_empty_query: envelope.input.query 为空
 *  - tavily_empty_results: 搜索返回空结果数组
 *  - tavily_error_<kind>: searchWeb 抛错，kind 来自 classifyTavilyError
 *  - search_unexpected_error: 其他未预期异常
 */
export const webSearchLocalExecutor: LocalExecutor = async (
  envelope: TaskEnvelope,
): Promise<OpenClawTaskResult> => {
  const taskId = envelope.taskId
  const startedAt = Date.now()

  // 1. 检查 Tavily 可用性
  if (!isTavilyAvailable()) {
    return {
      taskId,
      status: "failed",
      error: "tavily_not_configured",
      durationMs: Date.now() - startedAt,
      completedAt: new Date().toISOString(),
    }
  }

  // 2. 解析输入（仅消费 envelope.input，不重新创建 TaskEnvelope）
  const input = (envelope.input ?? {}) as {
    query?: string
    maxResults?: number
  }
  const query = typeof input.query === "string" ? input.query.trim() : ""
  if (!query) {
    return {
      taskId,
      status: "failed",
      error: "tavily_empty_query",
      durationMs: Date.now() - startedAt,
      completedAt: new Date().toISOString(),
    }
  }

  const maxResults =
    typeof input.maxResults === "number" && input.maxResults > 0
      ? Math.min(10, input.maxResults)
      : 5

  // 3. 调用真实 searchWeb
  let result: TavilySearchResult
  try {
    result = await searchWeb({
      query,
      maxResults,
      searchDepth: "basic",
      includeAnswer: true,
    })
  } catch (err) {
    // searchWeb 抛错时，附带 classified 字段（见 web-search.ts:349-352）
    const errMsg = err instanceof Error ? err.message : String(err)
    const classified = (err as { classified?: { kind?: string } }).classified
    const errorKind = classified?.kind
      ? `tavily_error_${classified.kind.replace(/-/g, "_")}`
      : "tavily_error_unknown"
    return {
      taskId,
      status: "failed",
      error: `${errorKind}: ${errMsg.slice(0, 200)}`,
      durationMs: Date.now() - startedAt,
      completedAt: new Date().toISOString(),
    }
  }

  // 4. 空结果检查（视为受控失败，不伪装成功）
  if (!result.results || result.results.length === 0) {
    return {
      taskId,
      status: "failed",
      error: "tavily_empty_results",
      durationMs: Date.now() - startedAt,
      completedAt: new Date().toISOString(),
    }
  }

  // 5. 成功：返回结构化输出
  return {
    taskId,
    status: "succeeded",
    outputs: {
      query: result.query,
      answer: result.answer ?? null,
      results: result.results.map((item) => ({
        title: item.title,
        url: item.url,
        content: item.content,
        score: item.score,
        publishedDate: item.publishedDate ?? null,
      })),
      resultCount: result.results.length,
      responseTime: result.responseTime,
      cached: result.cached ?? false,
    },
    durationMs: Date.now() - startedAt,
    completedAt: new Date().toISOString(),
  }
}

/**
 * 创建 web-search 专用 ExecutionAdapter。
 *
 * CHAT-P1.2b-v3 修订：
 *  - 默认走真实 OpenClaw HTTP gateway（useMock=false）
 *  - 仅当 OPENCLAW_WEB_SEARCH_MODE="mock" 时注入 webSearchLocalExecutor
 *  - "real" 模式下 HTTP 不可达时 fail closed，不隐式降级
 *
 * @param configOverrides 可选的配置覆盖（如 timeout、baseUrl 等）
 * @param modeOverride 可选的执行模式覆盖（用于测试注入）
 * @returns ExecutionAdapter 实例
 */
export function createWebSearchAdapter(
  configOverrides?: Partial<OpenClawAdapterConfig>,
  modeOverride?: string,
): ExecutionAdapter {
  const mode = getWebSearchExecutionMode(modeOverride)

  const baseConfig: OpenClawAdapterConfig = {
    baseUrl: process.env.OPENCLAW_BASE_URL ?? "http://localhost:7080/api/v1",
    apiKey: process.env.OPENCLAW_API_KEY ?? "",
    timeout: 30_000,
    useMock: false, // v3: 默认 false，走真实 HTTP gateway
    ...configOverrides,
  }

  // v3: 仅 mock 模式注入 localExecutor；real 模式不注入，HTTP 不可达时 fail closed
  if (mode === "mock") {
    return createOpenClawAdapter(baseConfig, webSearchLocalExecutor)
  }

  return createOpenClawAdapter(baseConfig)
}
