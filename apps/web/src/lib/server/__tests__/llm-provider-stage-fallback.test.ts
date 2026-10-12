/**
 * llm-provider 阶段感知跨 Provider 回退测试
 *
 * 复现（2026-08-31）生产 bug：render-html 固定 GLM-5.3-Flash（zai）生成 HTML，
 * Z.AI 超时 150s → 旧回退逻辑按环境优先级选中 MiniMax-M3（推理模型）。
 * 推理模型在 JSON 模式下 reasoning_content 抢占 max_tokens，输出必然截断，
 * 回退等于注定失败 —— HTML 阶段回退必须跳过推理模型（minimax / deepseek）。
 *
 * 2026-09-02 更新：render-html 主模型切回 deepseek-v4-flash（正式版 vision-exp；
 * GLM-5.3-FLASH 为强制思考模型不可关闭，延迟过高）。主调用经严格路由直接分发、
 * 不受 REASONING_PROVIDERS 限制；本套测试继续锁定「回退候选必须跳过推理模型」。
 *
 * 同时覆盖：
 * - callLlmJson 只试 candidates[0] 的单点问题 → 应遍历全部候选直到成功
 * - callDeepSeekJson 最终一次 5xx 会漏进正常解析分支（抛"未返回内容"而非 5xx），
 *   导致非瞬时错误判定命中、完全不回退
 * - 4xx 参数/鉴权类错误不回退（守护用例）
 *
 * 通过 stub 全局 fetch + 设置真实 env key 模拟 Provider 行为，
 * 走真实的 callDeepSeekJson / callMiniMaxJson / callOpenAICompatJson 代码路径。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

// 隔离 Anthropic SDK：在 jsdom 下空对象足够（我们不真发起调用）
vi.mock("@/lib/anthropic", () => ({ default: {} }))
vi.mock("@/lib/server/harness-llm", () => ({
  parseJsonLoose: (s: string) => JSON.parse(s),
}))

import { callLlmJson } from "@/lib/server/llm-provider"
import { RENDER_HTML_MODEL_ID } from "@/config/models"

/** 每个 URL 的模拟行为：abort=超时中断，ok=成功 JSON，{status}=该状态码错误 */
type FetchBehavior = "abort" | "ok" | { status: number }

const calls: { url: string; body: string }[] = []
let behaviorByUrl: (url: string) => FetchBehavior = () => "ok"

/** 统计某 host 的 chat/completions 调用次数（排除 moonshot /models 列表请求） */
function chatCallsOf(host: string): number {
  return calls.filter((c) => c.url.includes(host) && c.url.includes("chat/completions")).length
}

function stubFetch() {
  const fetchMock = vi.fn(
    (input: RequestInfo | URL, init?: RequestInit): Promise<unknown> => {
      const url = String(input)
      calls.push({ url, body: String(init?.body ?? "") })
      const behavior = behaviorByUrl(url)
      if (behavior === "abort") {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const err = new Error("This operation was aborted")
            err.name = "AbortError"
            reject(err)
          })
        })
      }
      if (behavior === "ok") {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ choices: [{ message: { content: '{"ok":true}' } }] }),
          text: async () => '{"ok":true}',
        })
      }
      return Promise.resolve({
        ok: false,
        status: behavior.status,
        json: async () => ({ error: "upstream error" }),
        text: async () => "upstream error",
      })
    },
  )
  vi.stubGlobal("fetch", fetchMock)
}

describe("llm-provider 阶段感知回退（HTML 渲染跳过推理模型）", () => {
  beforeEach(() => {
    calls.length = 0
    behaviorByUrl = () => "abort"
    // 显式清空，避免 vitest loadEnv 从 .env.local 注入真实 key（与 m112 测试同一约定）
    process.env.ANTHROPIC_API_KEY = ""
    process.env.DEEPSEEK_API_KEY = ""
    process.env.MINIMAX_API_KEY = ""
    process.env.ZHIPU_API_KEY = ""
    process.env.MOONSHOT_API_KEY = ""
    process.env.HARNESS_LLM_PROVIDER = ""
    // 跳过 resolveMoonshotModel 的 /models 探测，保证确定性
    process.env.MOONSHOT_MODEL = "kimi-k3"
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("render-html：DeepSeek 主模型超时后立即回退到 moonshot，绝不触碰 MiniMax 推理模型", async () => {
    process.env.DEEPSEEK_API_KEY = "deepseek-key"
    process.env.MOONSHOT_API_KEY = "moonshot-key"
    // 推理模型 key 已配置且可用 —— stage=html 回退候选中被排除（主调用不受此限）
    process.env.MINIMAX_API_KEY = "minimax-key"
    stubFetch()
    behaviorByUrl = (url) => (url.includes("api.deepseek.com") ? "abort" : "ok")

    const result = await callLlmJson({
      systemPrompt: "s",
      userPrompt: "u",
      model: RENDER_HTML_MODEL_ID,
      maxTokens: 1024,
      temperature: 0.3,
      timeoutMs: 40,
      stage: "html",
    })

    expect(result).toEqual({ ok: true })
    // 2026-09-01 语义更新：abort 是确定性故障，同 Provider 不再重试——
    // 主 Provider 只调 1 次即触发跨 Provider 回退（此前烧 2 倍超时预算）。
    expect(chatCallsOf("api.deepseek.com")).toBe(1)
    expect(chatCallsOf("moonshot")).toBe(1)
    expect(chatCallsOf("api.minimax.chat")).toBe(0)
    expect(chatCallsOf("open.bigmodel.cn")).toBe(0)
  })

  it("render-html：当唯一可用回退全是推理模型时，宁可失败也不回退到推理模型", async () => {
    process.env.DEEPSEEK_API_KEY = "deepseek-key"
    process.env.MINIMAX_API_KEY = "minimax-key"
    stubFetch()

    const err = await callLlmJson({
      systemPrompt: "s",
      userPrompt: "u",
      model: RENDER_HTML_MODEL_ID,
      maxTokens: 1024,
      timeoutMs: 40,
      stage: "html",
    }).catch((e: unknown) => e as Error)

    expect(err).toBeInstanceOf(Error)
    // 2026-09-01 语义更新：主 Provider abort 只调 1 次；抛出的是中文超时文案而非英文原文
    expect(chatCallsOf("api.deepseek.com")).toBe(1)
    expect(err.message).not.toContain("This operation was aborted")
    expect(err.message).toContain("请求超时")
    // minimax 可用但属推理模型 → 被排除；zai/moonshot/anthropic 未配置 → 无候选，直接抛主错误
    expect(chatCallsOf("api.minimax.chat")).toBe(0)
    expect(chatCallsOf("open.bigmodel.cn")).toBe(0)
  })

  it("回退候选逐一遍历：DeepSeek 超时 → MiniMax 500 → ZAI 500 → Moonshot 成功", async () => {
    process.env.DEEPSEEK_API_KEY = "deepseek-key"
    process.env.MINIMAX_API_KEY = "minimax-key"
    process.env.ZHIPU_API_KEY = "zhipu-key"
    process.env.MOONSHOT_API_KEY = "moonshot-key"
    stubFetch()
    behaviorByUrl = (url) => (url.includes("api.moonshot.cn") ? "ok" : { status: 500 })

    const result = await callLlmJson({
      systemPrompt: "s",
      userPrompt: "u",
      model: "deepseek-v4-flash",
      maxTokens: 1024,
      timeoutMs: 40,
    })

    expect(result).toEqual({ ok: true })
    expect(chatCallsOf("api.deepseek.com")).toBe(2)
    expect(chatCallsOf("api.minimax.chat")).toBe(2)
    expect(chatCallsOf("open.bigmodel.cn")).toBe(2)
    expect(chatCallsOf("moonshot")).toBe(1)
  })

  it("callDeepSeekJson 最终一次 5xx 也应视为瞬时错误并触发回退（而非漏进解析分支）", async () => {
    process.env.DEEPSEEK_API_KEY = "deepseek-key"
    process.env.MINIMAX_API_KEY = "minimax-key"
    stubFetch()
    behaviorByUrl = (url) => (url.includes("api.deepseek.com") ? { status: 500 } : "ok")

    const result = await callLlmJson({
      systemPrompt: "s",
      userPrompt: "u",
      model: "deepseek-v4-flash",
      maxTokens: 1024,
      timeoutMs: 40,
    })

    expect(result).toEqual({ ok: true })
    expect(chatCallsOf("api.deepseek.com")).toBe(2)
    expect(chatCallsOf("api.minimax.chat")).toBe(1)
  })

  it("守护：4xx 参数/鉴权类错误不触发回退", async () => {
    process.env.DEEPSEEK_API_KEY = "deepseek-key"
    process.env.MOONSHOT_API_KEY = "moonshot-key"
    stubFetch()
    behaviorByUrl = (url) => (url.includes("api.deepseek.com") ? { status: 400 } : "ok")

    await expect(
      callLlmJson({
        systemPrompt: "s",
        userPrompt: "u",
        model: RENDER_HTML_MODEL_ID,
        maxTokens: 1024,
        timeoutMs: 40,
      }),
    ).rejects.toThrow(/请求失败 \(400\)/)
    expect(chatCallsOf("api.deepseek.com")).toBe(1)
    expect(chatCallsOf("moonshot")).toBe(0)
  })
})
