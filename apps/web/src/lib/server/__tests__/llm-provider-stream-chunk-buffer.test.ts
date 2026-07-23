/**
 * streamDeepSeekShared 跨 chunk 行缓冲回归测试
 *
 * 修复的 bug：TCP 切包时 data: {...} 行被拆成两半，两半都 JSON.parse 失败被静默丢弃，导致 token 丢失
 * 修复方案：添加 lineBuffer 保留跨 chunk 的不完整行（与 sse-parser.ts 一致）
 *
 * 测试策略：
 * - Mock fetch 返回 ReadableStream，模拟 DeepSeek SSE 响应
 * - 故意将完整的 data: {...} 行切到两个 chunk 中（TCP 切包场景）
 * - 验证 onDelta 收到了所有 token，没有丢失
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

// 隔离 Anthropic SDK（jsdom 环境下会抛错）
vi.mock("@/lib/anthropic", () => ({ default: {} }))
vi.mock("@/lib/server/harness-llm", () => ({
  parseJsonLoose: (s: string) => JSON.parse(s),
}))

import { openChatStream } from "@/lib/server/llm-provider"

describe("streamDeepSeekShared 跨 chunk 行缓冲", () => {
  beforeEach(() => {
    process.env.DEEPSEEK_API_KEY = "sk-test-fake"
    delete process.env.ANTHROPIC_API_KEY
    delete process.env.OPENAI_API_KEY
    delete process.env.GEMINI_API_KEY
    delete process.env.MINIMAX_API_KEY
  })

  afterEach(() => {
    vi.restoreAllMocks()
    delete process.env.DEEPSEEK_API_KEY
  })

  /**
   * 构造模拟 DeepSeek SSE 响应的 ReadableStream
   * @param chunks 将完整的 SSE 字符串拆分成多个 chunk，模拟 TCP 切包
   */
  function makeSseStream(chunks: string[]): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder()
    return new ReadableStream({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(encoder.encode(chunk))
        }
        controller.close()
      },
    })
  }

  it("完整 SSE 行在一个 chunk 内时应正确解析所有 token", async () => {
    const sseData = [
      'data: {"choices":[{"delta":{"content":"你好"}}]}',
      "",
      'data: {"choices":[{"delta":{"content":"世界"}}]}',
      "",
      "data: [DONE]",
      "",
      "",
    ].join("\n")

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(makeSseStream([sseData]), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    )

    const deltas: { text: string; isReasoning: boolean }[] = []
    await openChatStream(
      {
        provider: "deepseek",
        model: "deepseek-chat",
        system: "test",
        messages: [],
        maxTokens: 100,
      },
      (text, isReasoning) => deltas.push({ text, isReasoning }),
    )

    expect(deltas).toEqual([
      { text: "你好", isReasoning: false },
      { text: "世界", isReasoning: false },
    ])
  })

  it("关键回归：完整 SSE 行被 TCP 切到两个 chunk 时不应丢失 token", async () => {
    // 故意将一条完整的 data: {...} 行切成两半
    // chunk1 末尾是 'data: {"choices":[{"delta":{"content":"你好"}}]'（不完整）
    // chunk2 开头是 '}\n\ndata: {"choices":[{"delta":{"content":"世界"}}]}\n\ndata: [DONE]\n\n'
    const chunk1 =
      'data: {"choices":[{"delta":{"content":"你好"}}]'
    const chunk2 =
      '}\n\ndata: {"choices":[{"delta":{"content":"世界"}}]}\n\ndata: [DONE]\n\n'

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(makeSseStream([chunk1, chunk2]), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    )

    const deltas: { text: string; isReasoning: boolean }[] = []
    await openChatStream(
      {
        provider: "deepseek",
        model: "deepseek-chat",
        system: "test",
        messages: [],
        maxTokens: 100,
      },
      (text, isReasoning) => deltas.push({ text, isReasoning }),
    )

    // 修复前：chunk1 的 data: {...} 不完整 → JSON.parse 失败 → "你好" 丢失
    // 修复后：lineBuffer 拼接 chunk1+chunk2 → 完整行 → JSON.parse 成功
    expect(deltas).toEqual([
      { text: "你好", isReasoning: false },
      { text: "世界", isReasoning: false },
    ])
  })

  it("多字节中文字符跨 chunk 不应丢失", async () => {
    // 模拟中文 token 在多个 chunk 之间被切开
    const chunk1 = 'data: {"choices":[{"delta":{"content":"抖音'
    const chunk2 = '：信息流广告"}}]}\n\ndata: {"choices":[{"delta":{"content":"快手：直播打赏"}}]}\n\ndata: [DONE]\n\n'

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(makeSseStream([chunk1, chunk2]), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    )

    const deltas: string[] = []
    await openChatStream(
      {
        provider: "deepseek",
        model: "deepseek-chat",
        system: "test",
        messages: [],
        maxTokens: 100,
      },
      (text) => deltas.push(text),
    )

    // 修复前：chunk1 不完整 → "抖音" 丢失
    // 修复后：lineBuffer 拼接 → 完整 token
    expect(deltas).toEqual(["抖音：信息流广告", "快手：直播打赏"])
  })

  it("reasoning_content 跨 chunk 不应丢失", async () => {
    const chunk1 = 'data: {"choices":[{"delta":{"reasoning_content":"思考'
    const chunk2 = '过程"}}]}\n\ndata: [DONE]\n\n'

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(makeSseStream([chunk1, chunk2]), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    )

    const deltas: { text: string; isReasoning: boolean }[] = []
    await openChatStream(
      {
        provider: "deepseek",
        model: "deepseek-chat",
        system: "test",
        messages: [],
        maxTokens: 100,
      },
      (text, isReasoning) => deltas.push({ text, isReasoning }),
    )

    expect(deltas).toEqual([{ text: "思考过程", isReasoning: true }])
  })

  it("多个 chunk 拼接成一行后应正确解析", async () => {
    // 一行被切成 3 个 chunk
    const chunk1 = 'data: {"choi'
    const chunk2 = 'ces":[{"delta":{"conte'
    const chunk3 = 'nt":"完整内容"}}]}\n\ndata: [DONE]\n\n'

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(makeSseStream([chunk1, chunk2, chunk3]), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    )

    const deltas: string[] = []
    await openChatStream(
      {
        provider: "deepseek",
        model: "deepseek-chat",
        system: "test",
        messages: [],
        maxTokens: 100,
      },
      (text) => deltas.push(text),
    )

    expect(deltas).toEqual(["完整内容"])
  })

  it("流结束时缓冲区中剩余的最后一行应被处理", async () => {
    // 最后一行没有尾随 \n\n，直接流结束
    const sseData =
      'data: {"choices":[{"delta":{"content":"第一"}}]}\n\n' +
      'data: {"choices":[{"delta":{"content":"第二"}}]}' // 无尾随换行

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(makeSseStream([sseData]), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    )

    const deltas: string[] = []
    await openChatStream(
      {
        provider: "deepseek",
        model: "deepseek-chat",
        system: "test",
        messages: [],
        maxTokens: 100,
      },
      (text) => deltas.push(text),
    )

    // 修复前：第二行无尾随 \n → lines.pop() 保留为 buffer → 流结束时不处理 → "第二" 丢失
    // 修复后：流结束后处理剩余 buffer
    expect(deltas).toEqual(["第一", "第二"])
  })
})
