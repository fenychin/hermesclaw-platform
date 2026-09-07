/**
 * ExecutionEvent 真实流替换（ExecutionEventAdapter）
 *
 * @deprecated M12+ 议题：本 adapter 设计意图是替换 mock 真实流，从未在生产路径激活；
 *   待 OpenClaw Gateway WebSocket 直连落地（M7+）后重写。当前阶段仅保留 dev/test 行为
 *   以验证映射语义，生产模式立即抛错以避免被误激活。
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

import { emitEvent } from "@orrix/agent-os/adapter"
import type { ExecutionEvent } from "@orrix/agent-os/event-contracts"
import { EXECUTION_EVENT_VERSION } from "@orrix/agent-os/event-contracts"
import { storeReceipt } from "@/lib/server/receipt-store"
import { writeAuditLog } from "@/lib/server/audit"
import { SYSTEM_WORKSPACE_ID } from "@/lib/server/system-workspace"
import type { GatewayClient } from "./gateway-client"

export class ExecutionEventAdapter {
  private started = false

  constructor(private readonly gateway: GatewayClient) {}

  start(): void {
    if (this.started) return

    // 生产模式禁用：本 Adapter 从未在生产路径激活，避免被误激活。
    // 待 OpenClaw Gateway WebSocket 直连落地（M7+）后重写。
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        "ExecutionEventAdapter 在生产模式禁用，等待 WebSocket 直连落地（M7+）",
      )
    }

    this.started = true

    this.gateway.onGatewayEvent("execution_event", (_e, p) => {
      if (p && typeof p === "object") this.handleExec(p as Record<string, unknown>)
    })
    this.gateway.onGatewayEvent("channel_event", (_e, p) => {
      if (p && typeof p === "object") this.handleChannel(p as Record<string, unknown>)
    })
    // device_event 暂未实装对应业务路径：不在 ExecutionEvent 链路中伪造 session.created。
    // 设备配对/审批的真实事件流将在 M7+ 与 OpenClaw WebSocket 直连一并提供。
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
      // M11.2 #4：透传 traceId（与 ConnectorLease.traceId / AuditLog.traceId 对齐）
      // 优先从 payload.traceId 读取，其次从 envelope.metadata.traceId，最后用 crypto.randomUUID()
      const payloadTraceId = typeof payload?.["traceId"] === "string" ? (payload["traceId"] as string) : undefined
      let envelopeTraceId: string | undefined
      if (payload && typeof payload["envelope"] === "object" && payload["envelope"] !== null) {
        const env = payload["envelope"] as Record<string, unknown>
        if (typeof env["metadata"] === "object" && env["metadata"] !== null) {
          const meta = env["metadata"] as Record<string, unknown>
          if (typeof meta["traceId"] === "string") {
            envelopeTraceId = meta["traceId"]
          }
        }
      }
      const traceId: string = payloadTraceId ?? envelopeTraceId ?? `evt-${crypto.randomUUID()}`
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
        workspaceId: (payload?.workspaceId as string) ?? SYSTEM_WORKSPACE_ID,
        traceId,
        version: EXECUTION_EVENT_VERSION,
      })
      void writeAuditLog({
        actor: "system",
        action: "openclaw.execution_event.receipt",
        targetType: "action-receipt",
        targetId: `rcpt-${evt.eventId}`,
        detail: `ExecutionEvent ${evt.eventType}/${evt.status} → ActionReceipt 已生成`,
        riskLevel: "low",
        workspaceId: (payload?.workspaceId as string) ?? SYSTEM_WORKSPACE_ID,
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
