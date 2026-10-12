// @vitest-environment jsdom
/**
 * UX-3 修复回归测试：useReasoningChain 404 误报消除。
 *
 * 背景：修复前 /api/reasoning-traces/[traceId] 返回 404 时直接显示
 *   "Trace not found"，即使前端已有 liveTrace（SSE 实时推送）数据。
 *
 * 修复后：404 时若 liveTrace.steps 非空，则不设置 error；仅当无 liveTrace
 *   数据时才提示"推理记录尚未归档"。
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { renderHook, waitFor } from "@testing-library/react"
import { useReasoningChain } from "../use-task-execution"

describe("useReasoningChain —— UX-3 Trace not found 误报消除", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.stubGlobal("fetch", vi.fn())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("404 + 无 liveTrace 时显示\"推理记录尚未归档\"", async () => {
    vi.mocked(globalThis.fetch).mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ success: false, error: "not found" }), {
          status: 404,
        }),
      ),
    )

    const { result } = renderHook(() =>
      useReasoningChain({ traceId: "trace-1", streaming: false }),
    )

    await waitFor(() => expect(result.current.loading).toBe(false))

    expect(result.current.error).toBe("推理记录尚未归档")
    expect(result.current.steps).toHaveLength(0)
  })

  it("404 + 有 liveTrace 时不显示错误，且使用 liveTrace 步骤", async () => {
    vi.mocked(globalThis.fetch).mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ success: false, error: "not found" }), {
          status: 404,
        }),
      ),
    )

    const liveTrace = {
      traceId: "trace-1",
      steps: [
        {
          id: "step-1",
          type: "llm.generate",
          label: "生成",
          status: "passed",
          reasoning: "实时推理",
        },
      ],
    }

    const { result } = renderHook(() =>
      useReasoningChain({
        traceId: "trace-1",
        streaming: false,
        liveTrace,
      }),
    )

    await waitFor(() => expect(result.current.loading).toBe(false))

    expect(result.current.error).toBeNull()
    expect(result.current.steps).toHaveLength(1)
    expect(result.current.steps[0].label).toBe("生成")
    expect(result.current.traceId).toBe("trace-1")
  })

  it("成功归档时优先使用服务端 trace，并与 liveTrace 合并引用", async () => {
    const storedTrace = {
      traceId: "trace-1",
      steps: [
        {
          id: "step-archived",
          type: "llm.generate",
          label: "归档生成",
          status: "passed",
          dataSources: [{ type: "memory", id: "mem-1", label: "记忆 1" }],
        },
      ],
    }

    const liveTrace = {
      traceId: "trace-1",
      steps: [
        {
          id: "step-live",
          type: "intent.parse",
          label: "实时解析",
          status: "passed",
        },
      ],
    }

    vi.mocked(globalThis.fetch).mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ success: true, data: storedTrace }), {
          status: 200,
        }),
      ),
    )

    const { result } = renderHook(() =>
      useReasoningChain({
        traceId: "trace-1",
        streaming: false,
        liveTrace,
      }),
    )

    await waitFor(() => expect(result.current.loading).toBe(false))

    expect(result.current.error).toBeNull()
    expect(result.current.steps).toHaveLength(1)
    expect(result.current.steps[0].id).toBe("step-archived")
    expect(result.current.references).toHaveLength(1)
    expect(result.current.references[0].type).toBe("memory")
  })

  it("流式中始终优先使用 liveTrace，不查询归档", async () => {
    const liveTrace = {
      traceId: "trace-1",
      steps: [
        {
          id: "step-live",
          type: "llm.generate",
          label: "实时生成",
          status: "running",
        },
      ],
    }

    const { result } = renderHook(() =>
      useReasoningChain({
        traceId: "trace-1",
        streaming: true,
        liveTrace,
      }),
    )

    // 给 hook 一个 tick 确保 useEffect 不会触发
    await new Promise((r) => setTimeout(r, 50))

    expect(globalThis.fetch).not.toHaveBeenCalled()
    expect(result.current.error).toBeNull()
    expect(result.current.steps).toHaveLength(1)
    expect(result.current.steps[0].label).toBe("实时生成")
  })
})
