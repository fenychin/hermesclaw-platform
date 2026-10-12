/**
 * 深研 SSE 代理「动态 harness」回归测试（2026-09-01 根治 10 分钟转圈）
 *
 * 覆盖 stream/route.ts 代理管道的关键行为契约：
 * - 查询参数 / run_key / Last-Event-ID 透传到 Python service
 * - 上游 EOF → 代理流正常 close（非 error）
 * - 上游中途异常 → graceful close，让浏览器 EventSource 走「自动重连 + 注册表续传」
 * - 上游空闲超 90s → abort 上游并 close（不误杀 20s 心跳间隙）
 * - 客户端断开 → 立即中止上游（不烧搜索配额）
 *
 * mock 边界：withRBAC 透传 / env 固定 / logger 静默；上游 SSE 用手工 ReadableStream
 * 模拟（signal abort 时 error 流 —— 与真实 fetch 行为一致）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

vi.mock("@/lib/server/api-handler", () => ({
  withRBAC: (handler: unknown) => handler,
}))
vi.mock("@/lib/env", () => ({
  env: { researchServiceUrl: "http://research-svc.test:8600" },
}))
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

import { GET } from "@/app/api/search/research/stream/route"

const CTX = { userId: "u1", workspaceId: "ws-1", role: "MEMBER" } as never

const enc = new TextEncoder()
const dec = new TextDecoder()

// 手工控制的模拟上游 SSE 流（fetch mock 内赋值）
let upstreamCtl!: ReadableStreamDefaultController<Uint8Array>
let captured: { url: string; headers: Record<string, string>; signal?: AbortSignal }

beforeEach(() => {
  vi.clearAllMocks()
  captured = { url: "", headers: {} }
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      captured.url = String(input)
      captured.headers = (init?.headers ?? {}) as Record<string, string>
      captured.signal = init?.signal as AbortSignal | undefined
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          upstreamCtl = c
        },
      })
      // 真实 fetch 语义：signal abort → 挂起/后续 read 全部 reject
      captured.signal?.addEventListener(
        "abort",
        () => upstreamCtl.error(new Error("The operation was aborted")),
        { once: true },
      )
      return new Response(body, {
        status: 200,
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
      })
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function makeRequest(
  query: Record<string, string>,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
) {
  const url = new URL("http://localhost:3000/api/search/research/stream")
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v)
  return new Request(url, { headers, ...(signal ? { signal } : {}) })
}

describe("SSE 代理 harness：透传", () => {
  it("查询参数 + run_key 原样透传，响应保留 SSE 头与 no-buffering", async () => {
    const res = await GET(
      makeRequest({ topic: "储能", answers: "[]", run_key: "sess-123", model: "m1" }),
      CTX,
    )
    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toContain("text/event-stream")
    expect(res.headers.get("x-accel-buffering")).toBe("no")

    const u = new URL(captured.url)
    expect(u.pathname).toBe("/research/stream")
    expect(u.searchParams.get("topic")).toBe("储能")
    expect(u.searchParams.get("run_key")).toBe("sess-123")
    expect(u.searchParams.get("model")).toBe("m1")
  })

  it("浏览器重连携带 last-event-id → 上游收到 Last-Event-ID 头；首次连接不带", async () => {
    await GET(makeRequest({ topic: "t", answers: "[]" }, { "last-event-id": "42" }), CTX)
    expect(captured.headers["Last-Event-ID"]).toBe("42")

    await GET(makeRequest({ topic: "t", answers: "[]" }), CTX)
    expect(captured.headers["Last-Event-ID"]).toBeUndefined()
  })

  it("缺 topic → 400（防御性校验不放过非法参数）", async () => {
    const res = await GET(makeRequest({ answers: "[]" }), CTX)
    expect(res.status).toBe(400)
  })
})

describe("SSE 代理 harness：流生命周期", () => {
  it("上游 EOF → 代理流正常 close（done=true，不 error）", async () => {
    const res = await GET(makeRequest({ topic: "t", answers: "[]" }), CTX)
    upstreamCtl.enqueue(enc.encode('data: {"event":"ping"}\n\n'))
    upstreamCtl.close()

    const reader = res.body!.getReader()
    const first = await reader.read()
    expect(first.done).toBe(false)
    expect(dec.decode(first.value)).toContain('"event":"ping"')
    const second = await reader.read()
    expect(second.done).toBe(true)
  })

  it("上游中途异常 → graceful close（回归红线：绝不向下游 error，EventSource 才能自动重连续传）", async () => {
    const res = await GET(makeRequest({ topic: "t", answers: "[]" }), CTX)
    upstreamCtl.enqueue(enc.encode('data: {"event":"source_found"}\n\n'))
    upstreamCtl.error(new Error("upstream boom"))

    const reader = res.body!.getReader()
    const first = await reader.read()
    expect(first.done).toBe(false)
    // 关键：第二次 read 必须是干净 done，而不是 reject
    const second = await reader.read()
    expect(second.done).toBe(true)
  })

  it("上游空闲超过 90s → abort 上游 + 代理流 close（fake timers 加速）", async () => {
    vi.useFakeTimers()
    const res = await GET(makeRequest({ topic: "t", answers: "[]" }), CTX)
    upstreamCtl.enqueue(enc.encode('data: {"event":"plan_ready"}\n\n'))

    const reader = res.body!.getReader()
    const first = await reader.read()
    expect(first.done).toBe(false)

    // 之后上游永久静默：第二次 read 挂起，直到空闲计时器触发
    const secondPromise = reader.read()
    await vi.advanceTimersByTimeAsync(90_001)
    const second = await secondPromise
    expect(second.done).toBe(true)
    expect(captured.signal?.aborted).toBe(true)
  })

  it("客户端断开 → 立即中止上游（不烧搜索配额）", async () => {
    const clientAbort = new AbortController()
    const res = await GET(makeRequest({ topic: "t", answers: "[]" }, {}, clientAbort.signal), CTX)
    upstreamCtl.enqueue(enc.encode('data: {"event":"source_found"}\n\n'))

    const reader = res.body!.getReader()
    const first = await reader.read()
    expect(first.done).toBe(false)

    clientAbort.abort()
    const second = await reader.read()
    expect(second.done).toBe(true)
    expect(captured.signal?.aborted).toBe(true)
  })
})
