// @vitest-environment jsdom
/**
 * useExecutionProposalStream Hook 测试
 *
 * HermesClaw V3 第 4 批-4.3 新增。
 * 覆盖 SSE 连接 / snapshot & event 接收 / 断线重连 / 事件上限 / 清理。
 *
 * 合同约束：
 * - 通过 EventSource 订阅 /api/execution-proposals/:id/stream
 * - 断线自动重连（3s 退避，最多 5 次）
 * - 超过 5 次重连后变为 disconnected
 * - events 最多保留 100 条
 * - 不使用 setInterval 模拟进度
 * - 清理时关闭 EventSource
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { renderHook, act, waitFor } from "@testing-library/react"
import { useExecutionProposalStream } from "@/hooks/use-execution-proposal-stream"
import type { ExecutionProposalProjection } from "@hermesclaw/event-contracts"

// ─── Mock EventSource ─────────────────────────────────────────────

class MockEventSource {
  static instances: MockEventSource[] = []
  url: string
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onerror: (() => void) | null = null
  close = vi.fn()

  constructor(url: string) {
    this.url = url
    MockEventSource.instances.push(this)
  }

  emitOpen() {
    if (this.onopen) this.onopen()
  }

  emitMessage(data: unknown) {
    if (this.onmessage) this.onmessage({ data: JSON.stringify(data) })
  }

  emitError() {
    if (this.onerror) this.onerror()
  }

  static reset() {
    MockEventSource.instances = []
  }

  static last(): MockEventSource | undefined {
    return MockEventSource.instances[MockEventSource.instances.length - 1]
  }
}

vi.stubGlobal("EventSource", MockEventSource)

// ─── 辅助函数 ─────────────────────────────────────────────────────

function makeProposal(
  overrides: Partial<ExecutionProposalProjection> = {},
): ExecutionProposalProjection {
  return {
    proposalId: "prop-test-001",
    title: "测试执行提案",
    status: "approved",
    automationLevel: "L2",
    riskLevel: "medium",
    approvalStatus: "approved",
    requiresHumanApproval: false,
    receiptCompleteness: "complete",
    updatedAt: "2026-07-14T00:00:00+08:00",
    ...overrides,
  }
}

// ─── 测试 ─────────────────────────────────────────────────────────

describe("useExecutionProposalStream — SSE 订阅", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    MockEventSource.reset()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it("初始化时连接 SSE，URL 指向 proposal stream", () => {
    renderHook(() =>
      useExecutionProposalStream({ proposalId: "prop-001" }),
    )

    // renderHook 在 act 中刷新 passive effects，EventSource 同步创建
    expect(MockEventSource.instances).toHaveLength(1)
    expect(MockEventSource.instances[0].url).toBe(
      "/api/execution-proposals/prop-001/stream",
    )
  })

  it("接收 snapshot 事件后更新 events 与 lastEventAt", async () => {
    const { result } = renderHook(() =>
      useExecutionProposalStream({ proposalId: "prop-001" }),
    )
    const es = MockEventSource.last()!

    await act(async () => {
      es.emitMessage({ type: "snapshot", proposal: makeProposal() })
    })

    expect(result.current.events).toHaveLength(1)
    expect(result.current.events[0].type).toBe("snapshot")
    expect(result.current.events[0].proposal?.proposalId).toBe("prop-test-001")
    expect(result.current.lastEventAt).not.toBeNull()
  })

  it("接收 event 事件后添加到 events 列表", async () => {
    const { result } = renderHook(() =>
      useExecutionProposalStream({ proposalId: "prop-001" }),
    )
    const es = MockEventSource.last()!

    await act(async () => {
      es.emitMessage({
        type: "event",
        eventType: "run.started",
        createdAt: "2026-07-14T00:00:01+08:00",
        traceId: "trace-001",
      })
    })
    await act(async () => {
      es.emitMessage({
        type: "event",
        eventType: "run.completed",
        createdAt: "2026-07-14T00:00:02+08:00",
        traceId: "trace-002",
      })
    })

    expect(result.current.events).toHaveLength(2)
    expect(result.current.events[0].eventType).toBe("run.started")
    expect(result.current.events[1].eventType).toBe("run.completed")
  })

  it("断线后 connectionStatus 变为 reconnecting", async () => {
    const { result } = renderHook(() =>
      useExecutionProposalStream({ proposalId: "prop-001" }),
    )
    const es = MockEventSource.last()!

    await act(async () => {
      es.emitError()
    })

    expect(result.current.connectionStatus).toBe("reconnecting")
    expect(es.close).toHaveBeenCalled()
  })

  it("断线后 3 秒自动重连，创建新 EventSource", async () => {
    renderHook(() =>
      useExecutionProposalStream({ proposalId: "prop-001" }),
    )
    expect(MockEventSource.instances).toHaveLength(1)

    const es = MockEventSource.last()!
    await act(async () => {
      es.emitError()
    })

    await act(async () => {
      vi.advanceTimersByTimeAsync(3_000)
    })

    expect(MockEventSource.instances.length).toBe(2)
  })

  it("超过 5 次重连后变为 disconnected", async () => {
    const { result } = renderHook(() =>
      useExecutionProposalStream({ proposalId: "prop-001" }),
    )

    // 触发 6 次错误（5 次重连 + 第 6 次超出上限）
    for (let i = 0; i < 6; i++) {
      const es = MockEventSource.last()!
      await act(async () => {
        es.emitError()
      })
      await act(async () => {
        vi.advanceTimersByTimeAsync(3_000)
      })
    }

    expect(result.current.connectionStatus).toBe("disconnected")
  })

  it("events 最多保留 100 条", async () => {
    const { result } = renderHook(() =>
      useExecutionProposalStream({ proposalId: "prop-001" }),
    )
    const es = MockEventSource.last()!

    await act(async () => {
      for (let i = 0; i < 105; i++) {
        es.emitMessage({
          type: "event",
          eventType: "run.tick",
          traceId: `trace-${i}`,
        })
      }
    })

    expect(result.current.events.length).toBe(100)
    // 保留最后 100 条（旧的被丢弃）
    expect(result.current.events[0].traceId).toBe("trace-5")
    expect(result.current.events[99].traceId).toBe("trace-104")
  })

  it("不使用 setInterval 模拟进度", async () => {
    const setIntervalSpy = vi.spyOn(global, "setInterval")

    renderHook(() =>
      useExecutionProposalStream({ proposalId: "prop-001" }),
    )
    const es = MockEventSource.last()!

    await act(async () => {
      es.emitMessage({ type: "snapshot", proposal: makeProposal() })
    })
    await act(async () => {
      es.emitMessage({
        type: "event",
        eventType: "run.started",
        traceId: "trace-001",
      })
    })
    // 推进时间，确认没有 interval 被注册触发
    await act(async () => {
      vi.advanceTimersByTimeAsync(10_000)
    })

    expect(setIntervalSpy).not.toHaveBeenCalled()
    setIntervalSpy.mockRestore()
  })

  it("清理时关闭 EventSource", () => {
    const { unmount } = renderHook(() =>
      useExecutionProposalStream({ proposalId: "prop-001" }),
    )
    const es = MockEventSource.last()!
    expect(es.close).not.toHaveBeenCalled()

    unmount()

    expect(es.close).toHaveBeenCalled()
  })
})
