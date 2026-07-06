/**
 * ExecutionEventAdapter 单元测试（M11.2 / Capability #2 修复回归）
 *
 * 关键断言：
 * 1. device_event **不再**被映射为 session.created 事件
 * 2. 现有 channel_event / execution_event 映射仍正常工作
 *
 * 不依赖真实 DB（直接用 MockGatewayClient + registerEventPublisher 注入捕获）。
 */

import { describe, it, expect, beforeEach, vi } from "vitest"
import type { ExecutionEvent } from "@hermesclaw/event-contracts"

class MockGatewayClient {
  private handlers = new Map<string, Array<(event: string, payload: unknown) => void>>()

  onGatewayEvent(event: string, handler: (event: string, payload: unknown) => void): void {
    if (!this.handlers.has(event)) this.handlers.set(event, [])
    this.handlers.get(event)!.push(handler)
  }

  offGatewayEvent(event: string, handler: (event: string, payload: unknown) => void): void {
    const arr = this.handlers.get(event)
    if (!arr) return
    const idx = arr.indexOf(handler)
    if (idx >= 0) arr.splice(idx, 1)
  }

  _fire(event: string, payload?: Record<string, unknown>): void {
    const hs = this.handlers.get(event) ?? []
    for (const h of hs) h(event, payload)
  }

  getState = () => "connected" as const
}

async function createAdapter(gateway: MockGatewayClient) {
  const { ExecutionEventAdapter } = await import("../execution-event-adapter")
  return new ExecutionEventAdapter(gateway as any)
}

describe("ExecutionEventAdapter（M11.2 device_event 修复）", () => {
  let captured: ExecutionEvent[]

  beforeEach(async () => {
    captured = []
    const { registerEventPublisher } = await import("@hermesclaw/openclaw-adapter")
    registerEventPublisher((event: ExecutionEvent) => captured.push(event))
  })

  it("device_event 不再被映射为 session.created（防止虚构 session 生命周期事件）", async () => {
    const gateway = new MockGatewayClient()
    const adapter = await createAdapter(gateway)

    adapter.start()

    gateway._fire("device_event", {
      deviceId: "device-001",
      deviceName: "iPhone 15",
      workspaceId: "default",
    })

    // 给异步事件循环一帧时间
    await new Promise((r) => setTimeout(r, 50))
    adapter.stop()

    // 关键断言：device_event → 0 个 ExecutionEvent
    expect(captured).toHaveLength(0)
  })

  it("device_event 即使 payload 含 sessionId 也不会触发 session.created", async () => {
    const gateway = new MockGatewayClient()
    const adapter = await createAdapter(gateway)

    adapter.start()

    gateway._fire("device_event", {
      deviceId: "device-002",
      sessionId: "fake-session-id", // 即便 payload 里有 sessionId 也不应被使用
      workspaceId: "default",
    })

    await new Promise((r) => setTimeout(r, 50))
    adapter.stop()

    expect(captured).toHaveLength(0)
  })

  it("channel_event(sent) 仍正确映射为 tool.call.completed", async () => {
    const gateway = new MockGatewayClient()
    const adapter = await createAdapter(gateway)

    adapter.start()

    gateway._fire("channel_event", {
      taskId: "task-c-001",
      workflowRunId: "run-c-001",
      channel: "telegram",
      status: "sent",
      connectorId: "tg-connector",
      workspaceId: "default",
    })

    await new Promise((r) => setTimeout(r, 50))
    adapter.stop()

    expect(captured).toHaveLength(1)
    expect(captured[0].eventType).toBe("tool.call.completed")
    expect(captured[0].status).toBe("completed")
  })

  it("execution_event(started) 仍正确映射为 run.started", async () => {
    const gateway = new MockGatewayClient()
    const adapter = await createAdapter(gateway)

    adapter.start()

    gateway._fire("execution_event", {
      taskId: "task-e-001",
      workflowRunId: "run-e-001",
      status: "started",
      workspaceId: "default",
    })

    await new Promise((r) => setTimeout(r, 50))
    adapter.stop()

    expect(captured).toHaveLength(1)
    expect(captured[0].eventType).toBe("run.started")
  })

  it("重复触发 device_event 累积仍为 0（无副作用）", async () => {
    const gateway = new MockGatewayClient()
    const adapter = await createAdapter(gateway)

    adapter.start()

    for (let i = 0; i < 5; i++) {
      gateway._fire("device_event", {
        deviceId: `device-${i}`,
        workspaceId: "default",
      })
    }

    await new Promise((r) => setTimeout(r, 50))
    adapter.stop()

    expect(captured).toHaveLength(0)
  })
})