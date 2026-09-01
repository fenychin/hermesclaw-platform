/**
 * llm-provider 超时 abort 处理测试
 *
 * 复现（2026-09-01）生产 bug：render-html 强制 GLM 生成上万 token 长 JSON，
 * 150s 内未完成 → AbortController.abort() → callOpenAICompatJson 的 catch 分支
 * 对最后一次尝试的 AbortError 走 `throw err` 原样抛出——undici 英文原文
 * "This operation was aborted" 穿透到路由层直接展示给用户。
 *
 * 两层缺陷：
 * 1. 同 Provider 重试对确定性超时无意义（同样输入+同样预算必然再超时），
 *    白白多烧 150s 后仍失败——abort 应立即抛出，交给跨 Provider 回退链
 * 2. 最终抛出的错误文案未翻译，用户看到英文 "This operation was aborted"
 *
 * 通过 stub 全局 fetch + 真实 AbortController 信号驱动真实 callLlmJson 路径。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

vi.mock("@/lib/anthropic", () => ({ default: {} }))
vi.mock("@/lib/server/harness-llm", () => ({
  parseJsonLoose: (s: string) => JSON.parse(s),
}))

import { callLlmJson } from "@/lib/server/llm-provider"

const calls: { url: string; body: string }[] = []

function chatCallsOf(host: string): number {
  return calls.filter((c) => c.url.includes(host) && c.url.includes("chat/completions")).length
}

/**
 * stub fetch：响应 fetch 的 abort 信号（模拟 undici 行为）。
 * okResponseByHost 可指定某 host 返回成功 JSON，其余一律挂起等待 abort。
 */
function stubFetch(okResponseByHost: string[] = []) {
  const fetchMock = vi.fn(
    (input: RequestInfo | URL, init?: RequestInit): Promise<unknown> => {
      const url = String(input)
      calls.push({ url, body: String(init?.body ?? "") })
      if (okResponseByHost.some((h) => url.includes(h))) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ choices: [{ message: { content: '{"ok":true}' } }] }),
          text: async () => '{"ok":true}',
        })
      }
      // 其余 host：挂起直到 abort 信号触发（真实超时路径）
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const err = new Error("This operation was aborted")
          err.name = "AbortError"
          reject(err)
        })
      })
    },
  )
  vi.stubGlobal("fetch", fetchMock)
}

describe("llm-provider 超时 abort：确定性超时不重试 + 中文文案", () => {
  beforeEach(() => {
    calls.length = 0
    process.env.ANTHROPIC_API_KEY = ""
    process.env.DEEPSEEK_API_KEY = ""
    process.env.MINIMAX_API_KEY = ""
    process.env.ZHIPU_API_KEY = ""
    process.env.MOONSHOT_API_KEY = ""
    process.env.HARNESS_LLM_PROVIDER = ""
    process.env.MOONSHOT_MODEL = "kimi-k3"
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("GLM 超时（无其他可用 Provider）：不同 Provider 重试烧双倍时间，直接抛出且文案为中文超时", async () => {
    process.env.ZHIPU_API_KEY = "zhipu-key"
    stubFetch()

    const err = await callLlmJson({
      systemPrompt: "s",
      userPrompt: "u",
      model: "glm-5-3-flash",
      maxTokens: 1024,
      timeoutMs: 40,
      stage: "html",
    }).catch((e: unknown) => e as Error)

    expect(err).toBeInstanceOf(Error)
    // 缺陷 1：同 Provider 对确定性超时重试毫无意义（40ms 预算烧两遍）
    expect(chatCallsOf("open.bigmodel.cn")).toBe(1)
    // 缺陷 2：英文原文不应穿透到用户可见层
    expect(err.message).not.toContain("This operation was aborted")
    expect(err.message).toContain("请求超时")
  })

  it("GLM 超时 → 跨 Provider 回退立即接管（moonshot 成功），总请求数 = 1（zai）+ 1（moonshot）", async () => {
    process.env.ZHIPU_API_KEY = "zhipu-key"
    process.env.MOONSHOT_API_KEY = "moonshot-key"
    stubFetch(["api.moonshot.cn"])

    const result = await callLlmJson({
      systemPrompt: "s",
      userPrompt: "u",
      model: "glm-5-3-flash",
      maxTokens: 1024,
      timeoutMs: 40,
      stage: "html",
    })

    expect(result).toEqual({ ok: true })
    // 修复前：zai 2 次（同 Provider 重试）+ moonshot 1 次 = 3 次调用、双倍超时预算
    expect(chatCallsOf("open.bigmodel.cn")).toBe(1)
    expect(chatCallsOf("moonshot")).toBe(1)
  })

  it("全部候选都超时：抛出的主错误仍是中文超时文案（非英文 abort 原文）", async () => {
    process.env.ZHIPU_API_KEY = "zhipu-key"
    process.env.MOONSHOT_API_KEY = "moonshot-key"
    stubFetch()

    const err = await callLlmJson({
      systemPrompt: "s",
      userPrompt: "u",
      model: "glm-5-3-flash",
      maxTokens: 1024,
      timeoutMs: 40,
      stage: "html",
    }).catch((e: unknown) => e as Error)

    expect(err).toBeInstanceOf(Error)
    expect(err.message).not.toContain("This operation was aborted")
    expect(err.message).toContain("请求超时")
  })
})
