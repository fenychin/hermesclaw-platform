/**
 * ExecutionEvent 真实流替换（ExecutionEventAdapter）
 *
 * M6b 阶段核心模块：将 Gateway WebSocket 真实事件流映射为项目既有的
 * ExecutionEvent 契约格式，替换 Mock ExecutionEvent 生成逻辑。
 *
 * 当前 Mock 生成位置：
 * - apps/web/src/lib/server/adapters/openclaw/mock.ts → mockExecuteTask()
 * - packages/openclaw-adapter/src/mock.ts → mockExecuteTask()
 *
 * 替换策略：
 * - Gateway 可连接时：本 Adapter 接收真实 WebSocket 事件
 * - Gateway 不可达时：降级为 Mock（保留原有逻辑）
 * - 调用方接口不变：emitEvent(executionEvent) + SSE 分发
 */

import { emitEvent } from "@hermesclaw/openclaw-adapter"
import type { ExecutionEvent } from "@hermesclaw/event-contracts"
import { EXECUTION_EVENT_VERSION } from "@hermesclaw/event-contracts"
import { storeReceipt } from "@/lib/server/receipt-store"
import { writeAuditLog } from "@/lib/server/audit"
import type { GatewayClient } from "./gateway-client"

export class ExecutionEventAdapter {
  private started = false

  constructor(private readonly gateway: GatewayClient) {}

  start(): void {
    if (this.started) return
    this.started = true

    this.gateway.onGatewayEvent("execution_event", (_e, p) => this.handleExec(p as any))
    this.gateway.onGatewayEvent("channel_event", (_e, p) => this.handleChannel(p as any))
    this.gateway.onGatewayEvent("device_event", (_e, p) => this.handleDevice(p as any))
  }

  stop(): void {
    this.started = false
  }

  // —— 执行事件映射 ——
  private handleExec(payload?: Record<string, unknown>): void {
    if (!payload) return
    const evt = this.toExecutionEvent(payload, this.mapExecStatus(payload))
    emitEvent(evt)
    void this.persistReceipt(evt, payload)
  }

  // —— Channel 事件映射 ——
  private handleChannel(payload?: Record<string, unknown>): void {
    if (!payload) return
    const status = payload.status as string
    const isFail = status === "failed" || status === "bounced"
    const isDone = status === "sent" || status === "delivered"
    const evt = this.toExecutionEvent(payload,
      isFail ? { eventType: "tool.call.failed", status: "failed" } :
      isDone ? { eventType: "tool.call.completed", status: "completed" } :
      { eventType: "tool.call.started", status: "started" }
    )
    emitEvent(evt)
    void this.persistReceipt(evt, payload)
  }

  // —— Device 事件映射 ——
  private handleDevice(payload?: Record<string, unknown>): void {
    if (!payload) return
    const evt = this.toExecutionEvent(payload, {
      eventType: "session.created" as ExecutionEvent["eventType"],
      status: "started" as const,
    })
    emitEvent(evt)
  }

  // —— 构造 ExecutionEvent ——
  private toExecutionEvent(
    p: Record<string, unknown>,
    { eventType, status }: { eventType: ExecutionEvent["eventType"]; status: ExecutionEvent["status"] },
  ): ExecutionEvent {
    return {
      eventId: `evt-${crypto.randomUUID()}`,
      taskId: (p.taskId as string) ?? `task-${Date.now()}`,
      workflowRunId: (p.workflowRunId as string) ?? `run-${Date.now()}`,
      runtimeId: "openclaw-runtime",
      eventType,
      status,
      timestamp: new Date().toISOString(),
      payload: p,
      connectorId: p.connectorId as string | undefined,
      deviceId: p.deviceId as string | undefined,
      version: EXECUTION_EVENT_VERSION,
    }
  }

  // —— 状态映射 ——
  private mapExecStatus(p: Record<string, unknown>) {
    const s = p.status as string
    if (s === "started") return { eventType: "run.started" as const, status: "started" as const }
    if (s === "completed" || s === "succeeded") return { eventType: "run.completed" as const, status: "completed" as const }
    if (s === "failed") return { eventType: "run.failed" as const, status: "failed" as const }
    return { eventType: "run.progress" as const, status: "progress" as const }
  }

  // —— ActionReceipt 持久化（完成/失败时） ——
  private async persistReceipt(evt: ExecutionEvent, payload?: Record<string, unknown>): Promise<void> {
    if (evt.status !== "completed" && evt.status !== "failed") return
    try {
      await storeReceipt({
        receiptId: `rcpt-${evt.eventId}`,
        taskId: evt.taskId,
        workflowRunId: evt.workflowRunId,
        connectorId: evt.connectorId ?? "openclaw-gateway",
        idempotencyKey: (payload?.idempotencyKey as string) ?? `idem-${evt.eventId}`,
        outcome: evt.status === "completed" ? "success" : "failure",
        executedAt: evt.timestamp,
        response: evt.payload,
        errorCode: evt.status === "failed" ? (payload?.error as string) : undefined,
        workspaceId: (payload?.workspaceId as string) ?? "default",
        version: EXECUTION_EVENT_VERSION,
      })
      void writeAuditLog({
        actor: "system",
        action: "openclaw.execution_event.receipt",
        targetType: "action-receipt",
        targetId: `rcpt-${evt.eventId}`,
        detail: `ExecutionEvent ${evt.eventType}/${evt.status} → ActionReceipt 已生成`,
        riskLevel: "low",
        workspaceId: (payload?.workspaceId as string) ?? "default",
      })
    } catch (err) {
      console.error("[ExecutionEventAdapter] Receipt persist failed:", err)
    }
  }
}

export function createExecutionEventAdapter(gateway: GatewayClient): ExecutionEventAdapter {
  return new ExecutionEventAdapter(gateway)
}

/** 独立映射函数（无 Adapter 实例时可用） */
export function mapGatewayEventToExecutionEvent(
  gw: { event: string; payload?: Record<string, unknown> },
): ExecutionEvent {
  const p = gw.payload ?? {}
  let eventType: ExecutionEvent["eventType"]
  let status: ExecutionEvent["status"]
  switch (gw.event) {
    case "channel_event": eventType = "tool.call.completed"; status = "completed"; break
    case "run.failed": eventType = "run.failed"; status = "failed"; break
    default: eventType = "run.progress"; status = "progress"
  }
  return {
    eventId: `evt-${crypto.randomUUID()}`,
    taskId: (p.taskId as string) ?? `task-${Date.now()}`,
    workflowRunId: (p.workflowRunId as string) ?? `run-${Date.now()}`,
    runtimeId: "openclaw-runtime",
    eventType, status,
    timestamp: new Date().toISOString(),
    payload: p,
    connectorId: p.connectorId as string | undefined,
    deviceId: p.deviceId as string | undefined,
    version: EXECUTION_EVENT_VERSION,
  }
}
