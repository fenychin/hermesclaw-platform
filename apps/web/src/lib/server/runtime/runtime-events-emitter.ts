/**
 * Runtime Pool 事件发射器（M11 阶段 — §L.3.3 修复）
 *
 * 独立于 openclaw-adapter/event-emitter.ts 的 ExecutionEvent 流，
 * 专门承载 `runtime.*` 事件族（heartbeat / lease.granted / reclaimed / incident）。
 *
 * 架构理由（对照 AGENTS.md §1.2 + §3.6 第一条）：
 * - ExecutionEvent 流是「任务执行流」（task 级），与 Runtime Pool 心跳是两套独立状态机
 * - Runtime Pool 自管理心跳通道，**不应混入 ExecutionEvent 流**
 * - §3.6 第一条冻结原则：「Hermes 是认知与治理内核，不承担执行通道细节」——
 *   Runtime 心跳属于 OpenClaw / RuntimePool 职责，应有独立通道
 *
 * 事件格式（与 ExecutionEvent 兼容最小集）：
 * - eventType: "runtime.heartbeat" | "runtime.lease.granted" | "runtime.lease.reclaimed" | "runtime.incident.opened"
 * - runtimeId: string
 * - workspaceId: string
 * - payload: { ... }
 * - timestamp: ISO string
 *
 * @module apps/web
 */

import { logger } from "@/lib/logger"

// ============================================================
// 事件类型
// ============================================================

/** Runtime Pool 自定义事件类型。 */
export type RuntimeEventType =
  | "runtime.heartbeat"
  | "runtime.lease.granted"
  | "runtime.lease.reclaimed"
  | "runtime.incident.opened"
  | "runtime.snapshot"

/** Runtime SSE 事件 payload（最小集 — 满足 §3.1 ExecutionEvent 字段约定）。 */
export interface RuntimeEvent {
  eventId: string
  eventType: RuntimeEventType
  runtimeId: string
  workspaceId: string
  payload: Record<string, unknown>
  timestamp: string
  version: "1.0"
}

// ============================================================
// 订阅者注册表
// ============================================================

interface RuntimeEventSubscriber {
  controller: ReadableStreamDefaultController<Uint8Array>
  filter: { workspaceId?: string }
  connectedAt: number
}

// 2026-10-30 同款修复：进程级单例（globalThis 承载），防 dev 分包多实例分裂
const globalForRuntimeEvents = globalThis as unknown as {
  __orrixRuntimeEventSubscribers?: Map<string, RuntimeEventSubscriber>
}
const subscribers =
  globalForRuntimeEvents.__orrixRuntimeEventSubscribers ??
  (globalForRuntimeEvents.__orrixRuntimeEventSubscribers = new Map<string, RuntimeEventSubscriber>())
const encoder = new TextEncoder()

// ============================================================
// 公开 API
// ============================================================

/**
 * 注册一个 Runtime SSE 订阅者。
 *
 * @param id 连接唯一标识（建议 crypto.randomUUID()）
 * @param controller ReadableStream controller
 * @param filter 事件过滤（workspaceId 可选）
 */
export function subscribeRuntimeEvents(
  id: string,
  controller: ReadableStreamDefaultController<Uint8Array>,
  filter: { workspaceId?: string } = {},
): void {
  subscribers.set(id, { controller, filter, connectedAt: Date.now() })
  logger.info("[runtime-events] 新订阅", { id, subscriberCount: subscribers.size })
}

/**
 * 取消注册 Runtime SSE 订阅者（连接关闭时调用）。
 */
export function unsubscribeRuntimeEvents(id: string): void {
  subscribers.delete(id)
  logger.info("[runtime-events] 取消订阅", { id, subscriberCount: subscribers.size })
}

/**
 * 获取当前活跃订阅者数量。
 */
export function getRuntimeEventSubscriberCount(): number {
  return subscribers.size
}

// ============================================================
// 事件发射
// ============================================================

/** 序列化 SSE 帧：`data: <JSON>\n\n` */
function formatSSEFrame(event: RuntimeEvent): Uint8Array {
  return encoder.encode(`data: ${JSON.stringify(event)}\n\n`)
}

/** 判断事件是否匹配订阅过滤器。 */
function matchesFilter(event: RuntimeEvent, filter: { workspaceId?: string }): boolean {
  if (filter.workspaceId && filter.workspaceId !== event.workspaceId) {
    return false
  }
  return true
}

/**
 * 发射一个 Runtime Pool 事件。
 *
 * 失败安全（§3.5 推理透明化约定同款原则）：
 * - 任何订阅者 controller 异常 → 静默剔除该订阅者，不影响其他订阅者
 * - 事件本身异常 → console.error，不抛出
 */
export function emitRuntimeEvent(event: RuntimeEvent): void {
  const frame = formatSSEFrame(event)
  for (const [id, entry] of subscribers) {
    if (!matchesFilter(event, entry.filter)) continue
    try {
      entry.controller.enqueue(frame)
    } catch {
      // 订阅者已断开，静默剔除
      subscribers.delete(id)
    }
  }
}
