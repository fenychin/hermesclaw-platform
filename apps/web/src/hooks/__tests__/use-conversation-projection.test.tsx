// @vitest-environment jsdom
/**
 * useConversationProjection Hook 测试
 *
 * v3.44.x-dev 修复回归:
 *   - 404 (服务端没这条 message 的投影) → 抛 ProjectionNotFoundError
 *     Hook 返回 { isNotFound: true, isError: false, loadError: null }
 *     调用方据此静默渲染 fallbackContent,不显示"执行详情暂不可用"。
 *   - 5xx / 网络异常 → 抛 ProjectionLoadError
 *     Hook 返回 { isNotFound: false, isError: true, loadError: Error }
 *   - 200 但 success=false → 同样视为 loadError
 *
 * 这条契约解决: 客户端 messageId 是 Date.now() 字符串、服务端根本
 * 没有这条 message 时,旧逻辑把 404 当成 error 触发"执行详情暂不可用"
 * 误导提示的问题。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { renderHook, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
  useConversationProjection,
  ProjectionNotFoundError,
  ProjectionLoadError,
} from "@/hooks/use-conversation-projection"

// ────────────────────────────────────────────────
//  fetch mock —— 用 vi.spyOn 替换 globalThis.fetch,
//  覆盖 setup.ts 中 default global fetch (它会拦截我们的测试)
// ────────────────────────────────────────────────

let fetchSpy: ReturnType<typeof vi.spyOn> | undefined

function installFetchMock(impl: Parameters<typeof vi.fn>[0]) {
  // 强制覆盖 globalThis.fetch (包括 jsdom 内部的 window.fetch)
  fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(impl)
}

function restoreFetch() {
  fetchSpy?.mockRestore()
  fetchSpy = undefined
}

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      // hook 内 useQuery 有 retry: 1,但 mockImplementation 在 retry 时
      // 仍返回同一响应,所以默认 retry: false 也行,这里保持与项目其它
      // 测试一致。
      queries: { retry: false, staleTime: 0, gcTime: 0 },
    },
  })
  // eslint-disable-next-line react/display-name
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
}

function makeResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    statusText: status === 200 ? "OK" : status === 404 ? "Not Found" : "Error",
    headers: { "content-type": "application/json" },
  })
}

const WAIT_TIMEOUT = 8000 // 覆盖 useQuery 内部 retry: 1 的指数退避

// ────────────────────────────────────────────────
//  错误类粒度契约
// ────────────────────────────────────────────────

describe("useConversationProjection —— 错误类粒度契约", () => {
  beforeEach(() => {
    restoreFetch()
  })

  afterEach(() => {
    restoreFetch()
    vi.clearAllMocks()
  })

  it("conversationId/messageId 任一为 null → 不发请求", () => {
    installFetchMock(vi.fn())
    renderHook(
      () => useConversationProjection(null, "msg-1"),
      { wrapper: createWrapper() },
    )
    expect((globalThis.fetch as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled()

    renderHook(
      () => useConversationProjection("conv-1", null),
      { wrapper: createWrapper() },
    )
    expect((globalThis.fetch as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled()
  })

  it("200 success → data 正常返回,isError=false,isNotFound=false", async () => {
    const fakeProjection = {
      meta: { automationLevel: "L1" },
      blocks: [{ kind: "answer", markdown: "hello" }],
    }
    const fetchFn = vi.fn().mockResolvedValue(
      makeResponse({ success: true, data: { projection: fakeProjection } }, 200),
    )
    installFetchMock(fetchFn)

    const { result } = renderHook(
      () => useConversationProjection("conv-1", "msg-1"),
      { wrapper: createWrapper() },
    )

    await waitFor(
      () => {
        expect(result.current.data).toBeDefined()
      },
      { timeout: WAIT_TIMEOUT },
    )

    expect(result.current.data).toEqual(fakeProjection)
    expect(result.current.isError).toBe(false)
    expect(result.current.isNotFound).toBe(false)
    expect(result.current.loadError).toBeNull()
    expect(fetchFn).toHaveBeenCalledWith(
      "/api/conversations/conv-1/messages/msg-1/projection",
    )
  })

  it("404 → 抛 ProjectionNotFoundError,isError=false,isNotFound=true,loadError=null", async () => {
    const fetchFn = vi.fn().mockResolvedValue(
      makeResponse({ success: false, error: "Projection not found" }, 404),
    )
    installFetchMock(fetchFn)

    const { result } = renderHook(
      () => useConversationProjection("conv-1", "msg-timestamp-client"),
      { wrapper: createWrapper() },
    )

    await waitFor(
      () => {
        expect(result.current.isNotFound).toBe(true)
      },
      { timeout: WAIT_TIMEOUT },
    )

    // 关键契约:404 不应被当成 isError
    expect(result.current.isError).toBe(false)
    expect(result.current.isNotFound).toBe(true)
    expect(result.current.loadError).toBeNull()
    expect(result.current.error).toBeInstanceOf(ProjectionNotFoundError)
    expect(result.current.data).toBeUndefined()
  })

  it("500 → 抛 ProjectionLoadError,isError=true,isNotFound=false,loadError 有值", async () => {
    const fetchFn = vi.fn().mockResolvedValue(
      makeResponse({ success: false, error: "server error" }, 500),
    )
    installFetchMock(fetchFn)

    const { result } = renderHook(
      () => useConversationProjection("conv-1", "msg-1"),
      { wrapper: createWrapper() },
    )

    await waitFor(
      () => {
        expect(result.current.isError).toBe(true)
      },
      { timeout: WAIT_TIMEOUT },
    )

    expect(result.current.isNotFound).toBe(false)
    expect(result.current.loadError).toBeInstanceOf(ProjectionLoadError)
    expect(result.current.loadError?.message).toContain("500")
  })

  it("200 但 success=false → 视为 loadError", async () => {
    const fetchFn = vi.fn().mockImplementation(
      async () =>
        new Response(JSON.stringify({ success: false, error: "数据格式异常" }), {
          status: 200,
          statusText: "OK",
          headers: { "content-type": "application/json" },
        }),
    )
    installFetchMock(fetchFn)

    const { result } = renderHook(
      () => useConversationProjection("conv-1", "msg-1"),
      { wrapper: createWrapper() },
    )

    await waitFor(
      () => {
        expect(result.current.isError).toBe(true)
      },
      { timeout: WAIT_TIMEOUT },
    )

    expect(result.current.isNotFound).toBe(false)
    expect(result.current.loadError).toBeInstanceOf(ProjectionLoadError)
    expect(result.current.loadError?.message).toBe("projection response invalid")
  })

  it("200 但 data.projection 缺失 → 视为 loadError", async () => {
    const fetchFn = vi.fn().mockImplementation(
      async () =>
        new Response(JSON.stringify({ success: true, data: {} }), {
          status: 200,
          statusText: "OK",
          headers: { "content-type": "application/json" },
        }),
    )
    installFetchMock(fetchFn)

    const { result } = renderHook(
      () => useConversationProjection("conv-1", "msg-1"),
      { wrapper: createWrapper() },
    )

    await waitFor(
      () => {
        expect(result.current.isError).toBe(true)
      },
      { timeout: WAIT_TIMEOUT },
    )

    expect(result.current.isNotFound).toBe(false)
    expect(result.current.loadError).toBeInstanceOf(ProjectionLoadError)
  })

  it("网络异常(fetch reject) → 抛 ProjectionLoadError", async () => {
    const fetchFn = vi.fn().mockRejectedValue(new Error("network down"))
    installFetchMock(fetchFn)

    const { result } = renderHook(
      () => useConversationProjection("conv-1", "msg-1"),
      { wrapper: createWrapper() },
    )

    await waitFor(
      () => {
        expect(result.current.isError).toBe(true)
      },
      { timeout: WAIT_TIMEOUT },
    )

    // 关键契约:网络异常 (非 404) 仍然 isError=true
    expect(result.current.isNotFound).toBe(false)
    expect(result.current.loadError).toBeInstanceOf(ProjectionLoadError)
  })

  it("ProjectionNotFoundError 是 Error 子类,且 kind === 'not_found'", () => {
    const e = new ProjectionNotFoundError("msg-test")
    expect(e).toBeInstanceOf(Error)
    expect(e.name).toBe("ProjectionNotFoundError")
    expect(e.kind).toBe("not_found")
    expect(e.message).toContain("msg-test")
  })

  it("ProjectionLoadError 是 Error 子类,且 kind === 'load_error'", () => {
    const e = new ProjectionLoadError("something broke")
    expect(e).toBeInstanceOf(Error)
    expect(e.name).toBe("ProjectionLoadError")
    expect(e.kind).toBe("load_error")
    expect(e.message).toBe("something broke")
  })
})

// ────────────────────────────────────────────────
//  调用方契约:这是 v3.44.x-dev 修复的核心,renderer 必须据此决策是否
//  显示"执行详情暂不可用"降级提示。
// ────────────────────────────────────────────────

describe("useConversationProjection —— renderer 决策依据", () => {
  beforeEach(() => {
    restoreFetch()
  })

  afterEach(() => {
    restoreFetch()
    vi.clearAllMocks()
  })

  it("404 时,isError 严格等于 false,isNotFound 严格等于 true（保证降级提示不显示）", async () => {
    const fetchFn = vi.fn().mockResolvedValue(makeResponse({ success: false }, 404))
    installFetchMock(fetchFn)

    const { result } = renderHook(
      () => useConversationProjection("conv-1", "msg-1"),
      { wrapper: createWrapper() },
    )

    await waitFor(
      () => {
        expect(result.current.isNotFound).toBe(true)
      },
      { timeout: WAIT_TIMEOUT },
    )

    // 这条断言就是 v3.44.x-dev 修复的核心:
    // 客户端生成 messageId (Date.now / crypto.randomUUID) 时,服务端
    // 投影 API 返回 404,renderer 必须据此静默渲染 content,而非显示
    // "执行详情暂不可用"。
    expect(result.current.isError).toBe(false)
  })

  it("5xx 时,isError=true,isNotFound=false（保留降级提示）", async () => {
    const fetchFn = vi.fn().mockResolvedValue(makeResponse({ success: false }, 503))
    installFetchMock(fetchFn)

    const { result } = renderHook(
      () => useConversationProjection("conv-1", "msg-1"),
      { wrapper: createWrapper() },
    )

    await waitFor(
      () => {
        expect(result.current.isError).toBe(true)
      },
      { timeout: WAIT_TIMEOUT },
    )

    // 真错误(5xx) 必须保留 isError=true,renderer 据此显示降级提示
    expect(result.current.isNotFound).toBe(false)
  })
})
