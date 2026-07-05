/**
 * M9 Webhook Alarm Dispatcher 单元测试
 *
 * 验证：
 * - workspace 未配置 webhookUrl 时返回 delivered=false
 * - 有效 webhookUrl 时 fetch 投递成功
 * - webhookUrl 返回非 2xx 时返回 delivered=false
 * - fetch 抛错时返回 delivered=false（不向上抛）
 * - 仅支持 webhook 通道（其他 channel 返回 delivered=false）
 */

import { describe, it, expect, vi, beforeEach } from "vitest"

// Mock prisma（避免真实 DB）
vi.mock("../../prisma", () => ({
  prisma: {
    workspaceSettings: {
      findUnique: vi.fn(),
    },
  },
}))

import { prisma } from "../../prisma"
import { createWebhookAlarmDispatcher } from "../webhook-alarm-dispatcher"

const mockFetch = vi.fn()

// Mock global fetch
;(globalThis as any).fetch = mockFetch

function mockSettings(webhookUrl: string | null) {
  return { workspaceId: "ws-test", webhookUrl }
}

describe("Webhook Alarm Dispatcher（M9 报警通道）", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockFetch.mockReset()
  })

  it("severity=high + 有效 webhookUrl → delivered=true（fetch 被调用）", async () => {
    ;(prisma.workspaceSettings.findUnique as any).mockResolvedValue(
      mockSettings("https://hooks.example.com/incident"),
    )
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => "ok",
    })

    const dispatcher = createWebhookAlarmDispatcher()
    const result = await dispatcher.dispatch({
      workspaceId: "ws-test",
      severity: "high",
      channel: "webhook",
      title: "Runtime Incident: rt-1 心跳超时",
      body: "incidentId=inc-1, runtimeId=rt-1",
      incidentId: "inc-1",
    })

    expect(result.delivered).toBe(true)
    expect(mockFetch).toHaveBeenCalledTimes(1)
    const callArgs = mockFetch.mock.calls[0]
    expect(callArgs[0]).toBe("https://hooks.example.com/incident")
    expect(callArgs[1].method).toBe("POST")
    const body = JSON.parse(callArgs[1].body)
    expect(body.type).toBe("runtime_incident")
    expect(body.severity).toBe("high")
    expect(body.incidentId).toBe("inc-1")
  })

  it("workspace 未配置 webhookUrl → delivered=false", async () => {
    ;(prisma.workspaceSettings.findUnique as any).mockResolvedValue(mockSettings(null))

    const dispatcher = createWebhookAlarmDispatcher()
    const result = await dispatcher.dispatch({
      workspaceId: "ws-test",
      severity: "critical",
      channel: "webhook",
      title: "t",
      body: "b",
      incidentId: "inc-1",
    })

    expect(result.delivered).toBe(false)
    expect(result.error).toContain("webhookUrl")
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it("webhook 返回 500 → delivered=false（含错误信息）", async () => {
    ;(prisma.workspaceSettings.findUnique as any).mockResolvedValue(
      mockSettings("https://hooks.example.com/incident"),
    )
    mockFetch.mockResolvedValue({
      ok: false,
      status: 500,
      text: async () => "Internal Server Error",
    })

    const dispatcher = createWebhookAlarmDispatcher()
    const result = await dispatcher.dispatch({
      workspaceId: "ws-test",
      severity: "high",
      channel: "webhook",
      title: "t",
      body: "b",
      incidentId: "inc-1",
    })

    expect(result.delivered).toBe(false)
    expect(result.error).toContain("500")
  })

  it("fetch 抛错 → delivered=false（不阻塞 incident 流程）", async () => {
    ;(prisma.workspaceSettings.findUnique as any).mockResolvedValue(
      mockSettings("https://hooks.example.com/incident"),
    )
    mockFetch.mockRejectedValue(new Error("network error"))

    const dispatcher = createWebhookAlarmDispatcher()
    const result = await dispatcher.dispatch({
      workspaceId: "ws-test",
      severity: "high",
      channel: "webhook",
      title: "t",
      body: "b",
      incidentId: "inc-1",
    })

    expect(result.delivered).toBe(false)
    expect(result.error).toContain("network error")
  })

  it("非 webhook 通道（如 email）→ delivered=false 且不调 fetch", async () => {
    ;(prisma.workspaceSettings.findUnique as any).mockResolvedValue(
      mockSettings("https://hooks.example.com/incident"),
    )

    const dispatcher = createWebhookAlarmDispatcher()
    const result = await dispatcher.dispatch({
      workspaceId: "ws-test",
      severity: "low",
      channel: "email",
      title: "t",
      body: "b",
      incidentId: "inc-1",
    })

    expect(result.delivered).toBe(false)
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it("超时（200ms）后 fetch 被 abort → delivered=false", async () => {
    ;(prisma.workspaceSettings.findUnique as any).mockResolvedValue(
      mockSettings("https://hooks.example.com/incident"),
    )
    mockFetch.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_, reject) => {
          // 监听 AbortController 的 abort 事件，更快地拒绝
          const signal = init?.signal as AbortSignal | undefined
          if (signal) {
            signal.addEventListener("abort", () =>
              reject(new DOMException("Aborted", "AbortError")),
            )
          }
          // 安全兜底：即使没 abort 也最终拒绝
          setTimeout(() => reject(new Error("timeout")), 10_000)
        }),
    )

    const dispatcher = createWebhookAlarmDispatcher({ timeoutMs: 200 })
    const start = Date.now()
    const result = await dispatcher.dispatch({
      workspaceId: "ws-test",
      severity: "high",
      channel: "webhook",
      title: "t",
      body: "b",
      incidentId: "inc-1",
    })
    const elapsed = Date.now() - start

    expect(result.delivered).toBe(false)
    expect(elapsed).toBeLessThan(1000) // 应在超时时间附近
  }, 3000)
})