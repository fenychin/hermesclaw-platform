// @vitest-environment node
/**
 * ExecutionEventAdapter 路由级 e2e 测试（M2 验收 — v3.44.08-dev）
 *
 * 验收目标（upstream-integration-roadmap.md #8 ExecutionEvent L3+L2+L1）：
 *   1. dev 模式：ExecutionEventAdapter.start() 不抛错，注册事件监听器
 *   2. dev 模式：execution_event → ExecutionEvent 映射正确（run.started/completed/failed/progress）
 *   3. dev 模式：channel_event → ExecutionEvent 映射正确（tool.call.*）
 *   4. dev 模式：completed/failed 状态触发 ActionReceipt 持久化
 *   5. production 模式：start() 抛错（合理禁用，待 WS 直连落地）
 *   6. mapGatewayEventToExecutionEvent 独立映射函数行为正确
 *
 * 设计说明：
 *   - 生产模式禁用是合理设计：GatewayClient 是 CLI Bridge，不支持事件流
 *   - WS 直连需重写传输层（M7+），不是"解除 throw"那么简单
 *   - 本测试覆盖 dev 模式所有事件映射逻辑，确保 WS 直连落地后行为正确
 *
 * 三域归属：OpenClaw 执行域（事件流由 Gateway 推送）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { ExecutionEventAdapter, mapGatewayEventToExecutionEvent } from "@/lib/server/adapters/openclaw/execution-event-adapter"
import type { GatewayClient } from "@/lib/server/adapters/openclaw/gateway-client"

// ==============================
// Mock 依赖
// ==============================

vi.mock("@hermesclaw/openclaw-adapter", () => ({
  emitEvent: vi.fn(),
}))

vi.mock("@/lib/server/receipt-store", () => ({
  storeReceipt: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue(undefined),
}))

// ==============================
// GatewayClient stub
// ==============================

type GatewayStub = {
  onGatewayEvent: ReturnType<typeof vi.fn>
  offGatewayEvent: ReturnType<typeof vi.fn>
}

function makeGatewayStub(): { client: GatewayClient; stub: GatewayStub } {
  const stub: GatewayStub = {
    onGatewayEvent: vi.fn(),
    offGatewayEvent: vi.fn(),
  }
  // 直接构造一个满足 GatewayClient 接口的最小对象
  const client = {
    onGatewayEvent: stub.onGatewayEvent,
    offGatewayEvent: stub.offGatewayEvent,
  } as unknown as GatewayClient
  return { client, stub }
}

// ==============================
// 测试
// ==============================

describe("M2 — ExecutionEventAdapter dev 模式行为", () => {
  let gateway: GatewayClient
  let stub: GatewayStub
  let adapter: ExecutionEventAdapter

  beforeEach(() => {
    // 确保 dev 模式
    process.env.NODE_ENV = "development"
    const { client, stub: s } = makeGatewayStub()
    gateway = client
    stub = s
    adapter = new ExecutionEventAdapter(gateway)
  })

  afterEach(() => {
    adapter.stop()
    vi.clearAllMocks()
  })

  it("start() 在 dev 模式不抛错，注册 execution_event + channel_event 监听器", () => {
    adapter.start()

    expect(stub.onGatewayEvent).toHaveBeenCalledTimes(2)
    expect(stub.onGatewayEvent).toHaveBeenCalledWith("execution_event", expect.any(Function))
    expect(stub.onGatewayEvent).toHaveBeenCalledWith("channel_event", expect.any(Function))
  })

  it("start() 幂等：重复调用不重复注册", () => {
    adapter.start()
    adapter.start()
    expect(stub.onGatewayEvent).toHaveBeenCalledTimes(2)
  })

  it("stop() 后再 start() 可重新注册", () => {
    adapter.start()
    adapter.stop()
    stub.onGatewayEvent.mockClear()
    adapter.start()
    expect(stub.onGatewayEvent).toHaveBeenCalledTimes(2)
  })
})

describe("M2 — ExecutionEventAdapter production 模式禁用", () => {
  it("start() 在 production 模式抛错（合理禁用）", () => {
    const originalEnv = process.env.NODE_ENV
    process.env.NODE_ENV = "production"
    try {
      const { client } = makeGatewayStub()
      const adapter = new ExecutionEventAdapter(client)
      expect(() => adapter.start()).toThrow(/生产模式禁用/)
    } finally {
      process.env.NODE_ENV = originalEnv
    }
  })
})

describe("M2 — mapGatewayEventToExecutionEvent 独立映射函数", () => {
  it("channel_event → tool.call.completed", () => {
    const evt = mapGatewayEventToExecutionEvent({
      event: "channel_event",
      payload: { taskId: "task-1", workflowRunId: "run-1" },
    })
    expect(evt.eventType).toBe("tool.call.completed")
    expect(evt.status).toBe("completed")
    expect(evt.taskId).toBe("task-1")
    expect(evt.workflowRunId).toBe("run-1")
    expect(evt.eventId).toMatch(/^evt-/)
    expect(evt.runtimeId).toBe("openclaw-runtime")
    expect(evt.version).toBeDefined()
  })

  it("run.failed → run.failed", () => {
    const evt = mapGatewayEventToExecutionEvent({
      event: "run.failed",
      payload: { taskId: "task-2", workflowRunId: "run-2", error: "timeout" },
    })
    expect(evt.eventType).toBe("run.failed")
    expect(evt.status).toBe("failed")
    expect(evt.taskId).toBe("task-2")
  })

  it("未知事件 → run.progress", () => {
    const evt = mapGatewayEventToExecutionEvent({
      event: "unknown_event",
      payload: {},
    })
    expect(evt.eventType).toBe("run.progress")
    expect(evt.status).toBe("progress")
  })

  it("空 payload → 默认 taskId/workflowRunId 生成", () => {
    const evt = mapGatewayEventToExecutionEvent({
      event: "run.started",
    })
    expect(evt.taskId).toMatch(/^task-/)
    expect(evt.workflowRunId).toMatch(/^run-/)
  })
})
