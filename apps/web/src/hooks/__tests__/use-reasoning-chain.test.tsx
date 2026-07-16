// @vitest-environment jsdom
/**
 * useReasoningChain Hook 测试
 *
 * v3.44.x-dev 修复回归:
 *   - 404 (trace 不存在) → 不设置 error (返回 null) — 服务端无记录是空数据
 *   - 5xx / 200 success=false → 设置 error (真错误)
 *   - liveTrace 存在 (即使是空骨架) → 跳过 API 调用,UI 层显示"暂无"
 *   - streaming=true → 跳过 API 调用,以 liveTrace 为准
 *
 * 这条契约解决: 客户端生成的 traceId (crypto.randomUUID) 在服务端
 * 持久化 trace API 返回 404 时,旧逻辑把 404 当成 error 触发
 * "推理链路加载失败"误导提示的问题。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { renderHook, waitFor } from "@testing-library/react"
import { useReasoningChain } from "@/hooks/use-task-execution"

// ────────────────────────────────────────────────
//  fetch mock
// ────────────────────────────────────────────────

let fetchSpy: ReturnType<typeof vi.spyOn> | undefined

function installFetchMock(impl: Parameters<typeof vi.fn>[0]) {
  fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(impl)
}

function restoreFetch() {
  fetchSpy?.mockRestore()
  fetchSpy = undefined
}

function makeResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    statusText: status === 200 ? "OK" : "Not Found",
    headers: { "content-type": "application/json" },
  })
}

const WAIT_TIMEOUT = 5000

// ────────────────────────────────────────────────
//  404 vs 真错误的语义区分
// ────────────────────────────────────────────────

describe("useReasoningChain —— 404 vs 真错误语义区分", () => {
  beforeEach(() => {
    restoreFetch()
  })

  afterEach(() => {
    restoreFetch()
    vi.clearAllMocks()
  })

  it("liveTrace=null + 404 → 不设置 error,空数据由 UI 显示「暂无」", async () => {
    const fetchFn = vi.fn().mockImplementation(
      async () => makeResponse({ success: false, error: "Trace not found" }, 404),
    )
    installFetchMock(fetchFn)

    const { result } = renderHook(() =>
      useReasoningChain({
        traceId: "client-uuid-no-server-record",
        liveTrace: null,
        streaming: false,
      }),
    )

    await waitFor(
      () => {
        expect(result.current.loading).toBe(false)
      },
      { timeout: WAIT_TIMEOUT },
    )

    // 关键契约:404 不应被当成 error
    expect(result.current.error).toBeNull()
    // steps 是从 effectiveTrace (liveTrace || storedTrace) 派生的,
    // 两者都为空,steps 自然是 []
    expect(result.current.steps).toEqual([])
  })

  it("liveTrace=null + 200 success → 正常解析 trace", async () => {
    const storedTrace = {
      traceId: "trace-001",
      steps: [
        {
          id: "step-1",
          type: "llm.generate",
          status: "completed",
          label: "生成分析",
        },
      ],
    }
    const fetchFn = vi.fn().mockImplementation(
      async () => makeResponse({ success: true, data: storedTrace }, 200),
    )
    installFetchMock(fetchFn)

    const { result } = renderHook(() =>
      useReasoningChain({
        traceId: "trace-001",
        liveTrace: null,
        streaming: false,
      }),
    )

    await waitFor(
      () => {
        expect(result.current.loading).toBe(false)
        expect(result.current.error).toBeNull()
      },
      { timeout: WAIT_TIMEOUT },
    )

    expect(result.current.steps).toHaveLength(1)
    expect(result.current.steps[0].id).toBe("step-1")
    expect(result.current.steps[0].status).toBe("completed")
  })

  it("liveTrace=null + 200 success=false → 设置 error", async () => {
    const fetchFn = vi.fn().mockImplementation(
      async () => makeResponse({ success: false, error: "数据格式异常" }, 200),
    )
    installFetchMock(fetchFn)

    const { result } = renderHook(() =>
      useReasoningChain({
        traceId: "trace-bad",
        liveTrace: null,
        streaming: false,
      }),
    )

    await waitFor(
      () => {
        expect(result.current.loading).toBe(false)
      },
      { timeout: WAIT_TIMEOUT },
    )

    expect(result.current.error).toBe("数据格式异常")
  })

  it("liveTrace=null + 500 → 设置 error", async () => {
    const fetchFn = vi.fn().mockImplementation(
      async () => makeResponse({ success: false, error: "server down" }, 500),
    )
    installFetchMock(fetchFn)

    const { result } = renderHook(() =>
      useReasoningChain({
        traceId: "trace-001",
        liveTrace: null,
        streaming: false,
      }),
    )

    await waitFor(
      () => {
        expect(result.current.loading).toBe(false)
      },
      { timeout: WAIT_TIMEOUT },
    )

    expect(result.current.error).toBe("server down")
  })

  it("网络异常(fetch reject) → 设置 error", async () => {
    const fetchFn = vi.fn().mockRejectedValue(new Error("network down"))
    installFetchMock(fetchFn)

    const { result } = renderHook(() =>
      useReasoningChain({
        traceId: "trace-001",
        liveTrace: null,
        streaming: false,
      }),
    )

    await waitFor(
      () => {
        expect(result.current.loading).toBe(false)
      },
      { timeout: WAIT_TIMEOUT },
    )

    expect(result.current.error).toBe("network down")
  })
})

// ────────────────────────────────────────────────
//  liveTrace 兜底逻辑 —— 跳过 API 调用
// ────────────────────────────────────────────────

describe("useReasoningChain —— liveTrace 兜底逻辑", () => {
  beforeEach(() => {
    restoreFetch()
  })

  afterEach(() => {
    restoreFetch()
    vi.clearAllMocks()
  })

  it("liveTrace 已传入 → 跳过 reasoning-traces API 调用", async () => {
    const fetchFn = vi.fn()
    installFetchMock(fetchFn)

    const liveTrace = {
      traceId: "trace-live-001",
      steps: [
        { id: "live-1", type: "llm.generate", status: "running", label: "live" },
      ],
    }

    const { result } = renderHook(() =>
      useReasoningChain({
        traceId: "trace-live-001",
        liveTrace,
        streaming: false,
      }),
    )

    // 给 useEffect 一点时间执行
    await new Promise((r) => setTimeout(r, 200))

    // 关键契约:liveTrace 存在时,不应该调用 /api/reasoning-traces/[traceId]
    const reasoningCalls = fetchFn.mock.calls.filter((c) => {
      const url = c[0] as string
      return url.includes("/api/reasoning-traces/")
    })
    expect(reasoningCalls).toHaveLength(0)

    // 应该用 liveTrace 的内容
    expect(result.current.steps).toHaveLength(1)
    expect(result.current.steps[0].id).toBe("live-1")
    expect(result.current.steps[0].status).toBe("running")
  })

  it("liveTrace 已传入 (即使是空骨架) → 不应因 404 设置 error", async () => {
    // 即便 mock 让 fetch 返回 404,liveTrace 存在时根本不会调用 fetch
    const fetchFn = vi.fn().mockImplementation(
      async () => makeResponse({ success: false, error: "Trace not found" }, 404),
    )
    installFetchMock(fetchFn)

    const liveTrace = { traceId: "trace-x", steps: [] }

    const { result } = renderHook(() =>
      useReasoningChain({
        traceId: "trace-x",
        liveTrace,
        streaming: false,
      }),
    )

    await new Promise((r) => setTimeout(r, 200))

    expect(result.current.error).toBeNull()
    expect(result.current.steps).toEqual([])
  })

  it("streaming=true → 跳过 reasoning-traces API 调用", async () => {
    const fetchFn = vi.fn()
    installFetchMock(fetchFn)

    const liveTrace = {
      traceId: "trace-streaming",
      steps: [{ id: "s1", type: "llm", status: "running", label: "streaming step" }],
    }

    const { result } = renderHook(() =>
      useReasoningChain({
        traceId: "trace-streaming",
        liveTrace,
        streaming: true,
      }),
    )

    await new Promise((r) => setTimeout(r, 200))

    // 关键契约:streaming 时,只以 liveTrace 为准,不调 API
    const reasoningCalls = fetchFn.mock.calls.filter((c) => {
      const url = c[0] as string
      return url.includes("/api/reasoning-traces/")
    })
    expect(reasoningCalls).toHaveLength(0)

    expect(result.current.steps).toHaveLength(1)
    expect(result.current.steps[0].label).toBe("streaming step")
  })

  it("traceId=null → 不发请求 (空状态)", () => {
    const fetchFn = vi.fn()
    installFetchMock(fetchFn)

    renderHook(() =>
      useReasoningChain({
        traceId: null,
        liveTrace: null,
        streaming: false,
      }),
    )

    expect(fetchFn).not.toHaveBeenCalled()
  })
})

// ────────────────────────────────────────────────
//  端到端契约:404 + liveTrace=null 时,UI 应能显示"暂无完整推理链路"
// ────────────────────────────────────────────────

describe("useReasoningChain —— 端到端契约:404 不再导致「加载失败」", () => {
  beforeEach(() => {
    restoreFetch()
  })

  afterEach(() => {
    restoreFetch()
    vi.clearAllMocks()
  })

  it("404 场景下,error 严格为 null,UI 据此显示「暂无」", async () => {
    // 这就是用户报告的问题:对话框末尾折叠框出现"推理链路加载失败：Trace not found"
    // 修复后:error=null,UI 显示"暂无完整推理链路"或不显示推理面板
    const fetchFn = vi.fn().mockImplementation(
      async () => makeResponse({ success: false, error: "Trace not found" }, 404),
    )
    installFetchMock(fetchFn)

    const { result } = renderHook(() =>
      useReasoningChain({
        traceId: "client-generated-trace-id",
        liveTrace: null,
        streaming: false,
      }),
    )

    await waitFor(
      () => {
        expect(result.current.loading).toBe(false)
      },
      { timeout: WAIT_TIMEOUT },
    )

    // 核心契约:404 时 error 必须为 null
    expect(result.current.error).toBeNull()
  })
})
