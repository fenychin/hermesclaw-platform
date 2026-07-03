// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest"
import { renderHook, act, waitFor } from "@testing-library/react"
import { useSearchRun } from "../use-search-run"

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
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ success: false, error: "traceId 缺失" }), {
        status: 400,
      }),
    )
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
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: {
            taskId: "search-abc",
            traceId: "trace-abc",
            policy: { riskLevel: "L3_high", requiresApproval: true },
            approvalCheckpointId: "cp-xyz",
          },
        }),
        { status: 200 },
      ),
    )
    const { result } = renderHook(() => useSearchRun())

    await act(async () => {
      await result.current.dispatch({ query: "hi", depth: "standard" })
    })

    expect(result.current.snapshot.phase).toBe("handoff_required")
    expect(result.current.snapshot.approvalCheckpointId).toBe("cp-xyz")
    expect(result.current.snapshot.riskLevel).toBe("L3_high")
  })

  it("dispatch 成功后启动轮询 → status 返回 succeeded 后 phase 更新", async () => {
    vi.spyOn(globalThis, "fetch")
      // dispatch 调用: 不需要审批,直接进入轮询
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: {
              taskId: "search-1",
              traceId: "trace-1",
              policy: { riskLevel: "L1_low", requiresApproval: false },
            },
          }),
          { status: 200 },
        ),
      )
      // 第 1 次 status
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: {
              executionStatus: "running",
              riskLevel: "L1_low",
              evidencePackLinks: { sourceUrls: ["https://a.com"] },
            },
          }),
          { status: 200 },
        ),
      )
      // 第 2 次 status → 终态 succeeded
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: {
              executionStatus: "succeeded",
              riskLevel: "L1_low",
              evidencePackLinks: {
                sourceUrls: ["https://a.com", "https://b.com"],
              },
            },
          }),
          { status: 200 },
        ),
      )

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
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({ success: false, error: "bad request" }),
        { status: 400 },
      ),
    )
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
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ success: false, error: "x" }),
          { status: 400 },
        ),
      )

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
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: {
              taskId: "search-2",
              traceId: "trace-2",
              policy: { riskLevel: "L0_low", requiresApproval: false },
            },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: { executionStatus: "succeeded", riskLevel: "L0_low" },
          }),
          { status: 200 },
        ),
      )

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
