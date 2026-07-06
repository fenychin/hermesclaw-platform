/**
 * M11.2 #2：ExecutionEventAdapter.persistReceipt 应透传 traceId
 *
 * 验证：
 * - payload 中携带 traceId 时，storeReceipt 被调用并传入相同 traceId
 * - payload.envelope.metadata.traceId 作为第二优先级来源
 * - 缺 traceId 时使用 crypto.randomUUID() 生成（每次不同）
 *
 * 实现策略：使用 vi.mock 替换 storeReceipt，观察入参。
 *
 * 注意：execution-event-adapter 在 dev 模式下可正常启动；生产模式会抛错。
 * 这里我们直接实例化 Adapter 但不调用 start()，而是手动触发 handleChannel/handleExec
 * 通过 mock gateway client 模拟事件。
 */
import { describe, it, expect, beforeEach, vi } from "vitest"

// === Mock storeReceipt 捕获入参 ===
const storeReceiptCalls: Array<Record<string, unknown>> = []
const writeAuditLogCalls: Array<Record<string, unknown>> = []

vi.mock("@/lib/server/receipt-store", () => ({
  storeReceipt: vi.fn(async (input: Record<string, unknown>) => {
    storeReceiptCalls.push(input)
  }),
  getReceiptsByTask: vi.fn(),
  getReceiptsByWorkflowRun: vi.fn(),
  getReceiptsByConnector: vi.fn(),
  getReceiptById: vi.fn(),
  findMissingReceipts: vi.fn(),
}))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn(async (input: Record<string, unknown>) => {
    writeAuditLogCalls.push(input)
  }),
}))

vi.mock("@hermesclaw/openclaw-adapter", () => ({
  emitEvent: vi.fn(),
  registerEventPublisher: vi.fn(),
  localSsePublisher: vi.fn(),
}))

// === 动态 import 在 mock 设置之后 ===
async function createAdapter() {
  const { ExecutionEventAdapter } = await import(
    "../adapters/openclaw/execution-event-adapter"
  )

  class MockGateway {
    private handlers = new Map<string, Array<(event: string, payload: unknown) => void>>()
    onGatewayEvent(event: string, handler: (event: string, payload: unknown) => void): void {
      if (!this.handlers.has(event)) this.handlers.set(event, [])
      this.handlers.get(event)!.push(handler)
    }
    offGatewayEvent(): void {}
    getState = () => "connected" as const
    _fire(event: string, payload?: Record<string, unknown>): void {
      const hs = this.handlers.get(event) ?? []
      for (const h of hs) h(event, payload)
    }
  }

  return {
    adapter: new ExecutionEventAdapter(new MockGateway() as any),
    MockGateway,
  }
}

describe("ExecutionEventAdapter.persistReceipt 透传 traceId（M11.2 #2）", () => {
  beforeEach(() => {
    storeReceiptCalls.length = 0
    writeAuditLogCalls.length = 0
    vi.clearAllMocks()
  })

  it("payload.traceId 透传到 storeReceipt（最高优先级）", async () => {
    const { adapter, MockGateway } = await createAdapter()
    const gw = (adapter as any).gateway as MockGateway

    const explicitTraceId = "trace-from-payload-001"

    adapter.start()
    // 触发 channel_event sent → completed
    gw._fire("channel_event", {
      taskId: "task-m112-001",
      workflowRunId: "run-m112-001",
      channel: "telegram",
      status: "sent",
      connectorId: "telegram-connector",
      idempotencyKey: "idem-m112-001",
      workspaceId: "ws-m112-test",
      traceId: explicitTraceId,
    })

    // 等待异步 persistReceipt 完成
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(storeReceiptCalls.length).toBe(1)
    expect(storeReceiptCalls[0].traceId).toBe(explicitTraceId)
  })

  it("payload.envelope.metadata.traceId 透传到 storeReceipt（第二优先级）", async () => {
    const { adapter, MockGateway } = await createAdapter()
    const gw = (adapter as any).gateway as MockGateway

    const envelopeTraceId = "trace-from-envelope-001"

    adapter.start()
    gw._fire("channel_event", {
      taskId: "task-m112-002",
      workflowRunId: "run-m112-002",
      channel: "email",
      status: "delivered",
      connectorId: "email-connector",
      idempotencyKey: "idem-m112-002",
      workspaceId: "ws-m112-test",
      envelope: {
        metadata: {
          traceId: envelopeTraceId,
        },
      },
    })

    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(storeReceiptCalls.length).toBe(1)
    expect(storeReceiptCalls[0].traceId).toBe(envelopeTraceId)
  })

  it("payload.traceId 优先于 payload.envelope.metadata.traceId", async () => {
    const { adapter, MockGateway } = await createAdapter()
    const gw = (adapter as any).gateway as MockGateway

    const payloadTraceId = "trace-priority-payload"
    const envelopeTraceId = "trace-priority-envelope"

    adapter.start()
    gw._fire("channel_event", {
      taskId: "task-m112-003",
      workflowRunId: "run-m112-003",
      channel: "whatsapp",
      status: "sent",
      connectorId: "wa-connector",
      idempotencyKey: "idem-m112-003",
      workspaceId: "ws-m112-test",
      traceId: payloadTraceId,
      envelope: {
        metadata: {
          traceId: envelopeTraceId,
        },
      },
    })

    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(storeReceiptCalls.length).toBe(1)
    // payload.traceId 优先
    expect(storeReceiptCalls[0].traceId).toBe(payloadTraceId)
  })

  it("缺 traceId 时使用 crypto.randomUUID() 生成的 fallback", async () => {
    const { adapter, MockGateway } = await createAdapter()
    const gw = (adapter as any).gateway as MockGateway

    adapter.start()
    gw._fire("channel_event", {
      taskId: "task-m112-004",
      workflowRunId: "run-m112-004",
      channel: "telegram",
      status: "sent",
      connectorId: "tg-connector",
      idempotencyKey: "idem-m112-004",
      workspaceId: "ws-m112-test",
      // 无 traceId
    })

    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(storeReceiptCalls.length).toBe(1)
    // fallback 格式 `evt-${crypto.randomUUID()}`
    expect(storeReceiptCalls[0].traceId).toMatch(/^evt-[0-9a-f-]{36}$/i)
  })

  it("execution_event 触发时同样透传 traceId", async () => {
    const { adapter, MockGateway } = await createAdapter()
    const gw = (adapter as any).gateway as MockGateway

    const execTraceId = "trace-from-exec-001"

    adapter.start()
    gw._fire("execution_event", {
      taskId: "task-m112-005",
      workflowRunId: "run-m112-005",
      status: "completed",
      connectorId: "exec-connector",
      idempotencyKey: "idem-m112-005",
      workspaceId: "ws-m112-test",
      traceId: execTraceId,
    })

    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(storeReceiptCalls.length).toBe(1)
    expect(storeReceiptCalls[0].traceId).toBe(execTraceId)
    expect(storeReceiptCalls[0].outcome).toBe("success")
  })
})