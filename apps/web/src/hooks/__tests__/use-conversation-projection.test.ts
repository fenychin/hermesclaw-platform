// @vitest-environment jsdom
/**
 * UX-3 修复回归测试：useConversationProjection 错误降级策略。
 *
 * 背景：修复前 projection API 返回 404 时被当作通用服务端异常，
 *   导致前端错误提示「执行详情暂不可用」。
 *
 * 修复后：404 抛出 ProjectionNotFoundError，调用方可通过 isNotFound 静默降级；
 *   其他 HTTP 错误仍显示降级提示。
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { renderHook, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createElement, type ReactNode } from "react"
import {
  useConversationProjection,
  ProjectionNotFoundError,
} from "../use-conversation-projection"

function createTestQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        retryDelay: 0,
        staleTime: 0,
        gcTime: 0,
      },
    },
  })
}

function createWrapper() {
  const queryClient = createTestQueryClient()
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, {
      client: queryClient,
      children,
    })
  }
}

describe("useConversationProjection —— UX-3 404 降级", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.stubGlobal("fetch", vi.fn())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("404 时 isNotFound=true，且不触发通用错误提示", async () => {
    vi.mocked(globalThis.fetch).mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ success: false, error: "not found" }), {
          status: 404,
        }),
      ),
    )

    const { result } = renderHook(
      () => useConversationProjection("conv-1", "msg-1"),
      { wrapper: createWrapper() },
    )

    await waitFor(
      () => expect(result.current.error).toBeInstanceOf(ProjectionNotFoundError),
      { timeout: 3000 },
    )

    expect(result.current.isNotFound).toBe(true)
    expect(result.current.data).toBeUndefined()
  })

  it("500 时 isNotFound=false，并保留服务端错误信息", async () => {
    vi.mocked(globalThis.fetch).mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ success: false, error: "server error" }), {
          status: 500,
        }),
      ),
    )

    const { result } = renderHook(
      () => useConversationProjection("conv-1", "msg-1"),
      { wrapper: createWrapper() },
    )

    await waitFor(
      () => expect(result.current.error).toBeInstanceOf(Error),
      { timeout: 3000 },
    )

    expect(result.current.isNotFound).toBe(false)
    expect(result.current.error?.message).toContain("projection fetch failed: 500")
  })

  it("成功时返回 projection 且 isNotFound=false", async () => {
    const projection = {
      version: "1.0",
      blocks: [{ kind: "answer", markdown: "hello" }],
      meta: {},
    }
    vi.mocked(globalThis.fetch).mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ success: true, data: { projection } }), {
          status: 200,
        }),
      ),
    )

    const { result } = renderHook(
      () => useConversationProjection("conv-1", "msg-1"),
      { wrapper: createWrapper() },
    )

    await waitFor(() => expect(result.current.data).toBeDefined())

    expect(result.current.isNotFound).toBe(false)
    expect(result.current.data).toEqual(projection)
  })

  it("未启用或参数为空时不发起请求", () => {
    renderHook(
      () => useConversationProjection(null, null, { enabled: true }),
      { wrapper: createWrapper() },
    )

    expect(globalThis.fetch).not.toHaveBeenCalled()
  })
})
