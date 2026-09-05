// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest"
import { renderHook, act, waitFor } from "@testing-library/react"
import { useSearchRun } from "../use-search-run"

// undici Response 的 headers init 在 vi.spyOn(fetch) 之后的构造中会被忽略
// （content-type 落成默认 text/plain），因此所有 mock 响应必须先构造、再挂到 spy 上。
function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  })
}

describe("useSearchRun —— MVP 联网搜索 run 协调", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it("初始 snapshot 为 idle 状态", () => {
    const { result } = renderHook(() => useSearchRun())
    expect(result.current.snapshot.phase).toBe("idle")
    expect(result.current.snapshot.taskId).toBeNull()
  })

  it("dispatch 失败时 snapshot 进入 failed", async () => {
    const mockRes = jsonResponse(
      { success: false, error: "traceId 缺失" },
      400,
    )
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(mockRes)
    const { result } = renderHook(() => useSearchRun())

    await act(async () => {
      const r = await result.current.dispatch({
        query: "hello",
        depth: "standard",
      })
      expect(r).toBeNull()
    })

    expect(result.current.snapshot.phase).toBe("failed")
    expect(result.current.snapshot.errorMessage).toContain("traceId")
  })

  it("dispatch 成功 + 返回 requiresApproval=true 时 → handoff_required", async () => {
    const mockRes = jsonResponse({
      success: true,
      data: {
        taskId: "search-abc",
        traceId: "trace-abc",
        policy: { riskLevel: "L3_high", requiresApproval: true },
        approvalCheckpointId: "cp-xyz",
      },
    })
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(mockRes)
    const { result } = renderHook(() => useSearchRun())

    await act(async () => {
      await result.current.dispatch({ query: "hi", depth: "standard" })
    })

    expect(result.current.snapshot.phase).toBe("handoff_required")
    expect(result.current.snapshot.approvalCheckpointId).toBe("cp-xyz")
    expect(result.current.snapshot.riskLevel).toBe("L3_high")
  })

  it("dispatch 成功后启动轮询 → status 返回 succeeded 后 phase 更新", async () => {
    // 先构造全部响应再挂 spy：mockResolvedValueOnce 参数在 spyOn 之后求值
    // 会让 undici Response 丢失 headers init（见文件头注释）
    const dispatchRes = jsonResponse({
      success: true,
      data: {
        taskId: "search-1",
        traceId: "trace-1",
        policy: { riskLevel: "L1_low", requiresApproval: false },
      },
    })
    const runningRes = jsonResponse({
      success: true,
      data: {
        executionStatus: "running",
        riskLevel: "L1_low",
        evidencePackLinks: { sourceUrls: ["https://a.com"] },
      },
    })
    const succeededRes = jsonResponse({
      success: true,
      data: {
        executionStatus: "succeeded",
        riskLevel: "L1_low",
        evidencePackLinks: {
          sourceUrls: ["https://a.com", "https://b.com"],
        },
      },
    })
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(dispatchRes)
      .mockResolvedValueOnce(runningRes)
      .mockResolvedValueOnce(succeededRes)

    const { result } = renderHook(() => useSearchRun())

    await act(async () => {
      await result.current.dispatch({ query: "Tesla", depth: "standard" })
    })

    await waitFor(
      () => {
        expect(result.current.snapshot.phase).toBe("succeeded")
      },
      { timeout: 12_000 },
    )
    expect(result.current.snapshot.sourceUrls).toEqual([
      "https://a.com",
      "https://b.com",
    ])
  }, 15_000)

  it("requestHandoff 直接设置本地状态为 handoff_required", () => {
    const { result } = renderHook(() => useSearchRun())
    act(() => {
      result.current.requestHandoff()
    })
    expect(result.current.snapshot.phase).toBe("handoff_required")
    expect(result.current.snapshot.failureReason).toBe(
      "captcha_handoff_triggered",
    )
  })

  it("失败态下 clear 重置 snapshot 回 idle", async () => {
    const mockRes = jsonResponse(
      { success: false, error: "bad request" },
      400,
    )
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(mockRes)
    const { result } = renderHook(() => useSearchRun())
    await act(async () => {
      await result.current.dispatch({ query: "x", depth: "standard" })
    })
    expect(result.current.snapshot.phase).toBe("failed")

    act(() => {
      result.current.clear()
    })
    expect(result.current.snapshot.phase).toBe("idle")
  })

  it("dispatch 必须 POST /api/search/runs 且 body 用 depthMode 字段（不是 depth）", async () => {
    const mockRes = jsonResponse({ success: false, error: "x" }, 400)
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(mockRes)

    const { result } = renderHook(() => useSearchRun())
    await act(async () => {
      await result.current.dispatch({ query: "Tesla", depth: "enhanced" })
    })

    expect(fetchSpy).toHaveBeenCalled()
    // 在累计所有测试用例的 fetch 调用中,找到本次 dispatch 调用 —— 即 dispatch 后
    // 立刻那次 /api/search/runs 调用,而不是后续轮询。
    const dispatchCall = (fetchSpy.mock.calls as Array<[string, RequestInit]>)
      .reverse()
      .find(
        ([u, init]) =>
          String(u) === "/api/search/runs" && init?.method === "POST",
      )!
    const [url, init] = dispatchCall
    expect(url).toBe("/api/search/runs")
    expect(init.method).toBe("POST")
    const body = JSON.parse(String(init.body))
    expect(body.depthMode).toBe("enhanced")
    // 关键回归保护：不允许出现 depth: "enhanced"（后端 schema 不接）
    expect(body.depth).toBeUndefined()
  })

  it("轮询必须命中 /api/search/runs/:id（不是 /api/search/status/:id）", async () => {
    const dispatchRes = jsonResponse({
      success: true,
      data: {
        taskId: "search-2",
        traceId: "trace-2",
        policy: { riskLevel: "L0_low", requiresApproval: false },
      },
    })
    const succeededRes = jsonResponse({
      success: true,
      data: { executionStatus: "succeeded", riskLevel: "L0_low" },
    })
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(dispatchRes)
      .mockResolvedValueOnce(succeededRes)

    const { result } = renderHook(() => useSearchRun())
    await act(async () => {
      await result.current.dispatch({ query: "x", depth: "standard" })
    })

    await waitFor(
      () => {
        expect(result.current.snapshot.phase).toBe("succeeded")
      },
      { timeout: 12_000 },
    )

    const urls = fetchSpy.mock.calls
      .map(([u]) => String(u))
      .filter((u) => u.startsWith("/api/search/"))
    expect(urls).toContain("/api/search/runs")
    expect(urls).toContain("/api/search/runs/search-2")
    expect(urls.some((u) => u.includes("/api/search/status/"))).toBe(false)
  }, 15_000)
})
