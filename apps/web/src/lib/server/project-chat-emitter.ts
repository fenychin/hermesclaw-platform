/**
 * 项目空间房间事件发射器（2026-10-18 M1 项目空间 IM 群聊）
 *
 * 独立于 runtime-events-emitter / intel-stream，专门承载 `room.*` 事件族：
 * 项目房间内（群聊会话 / 客服会话）消息创建、Agent 思考流、接管状态变更。
 *
 * 架构对照（AGENTS.md §1.2 三域原则）：
 * - 房间事件是「项目空间会话投影流」，不混入 ExecutionEvent 任务流（§3.6 同款隔离理由）
 * - 复用 runtime-events-emitter 的进程内订阅者注册表范式（Map<id, {controller, filter}>）
 *
 * 多实例边界：进程内内存广播，单实例（dev / 蓝绿单活跃色）下低延迟；
 * 水平扩容时需经 registerEventPublisher 类似 seam 注入 Redis PubSub（本次不实现），
 * 客户端断线重连以 since=messageId 从 DB 补齐保证不丢消息。
 *
 * 事件格式：
 * - eventType: "room.message.created" | "room.agent.thinking" | "room.takeover.changed"
 *   | "room.task.created" | "room.task.updated"（P2-9 任务生命周期回流群聊房间）
 * - projectId / conversationId / workspaceId 路由字段
 * - payload: { ... }
 * - timestamp: ISO string
 */

import { logger } from "@/lib/logger"

// ============================================================
// 事件类型
// ============================================================

export type ProjectRoomEventType =
  | "room.message.created"
  | "room.agent.thinking"
  | "room.takeover.changed"
  | "room.task.created"
  | "room.task.updated"

/** room.message.created 的消息投影（对齐 ConversationMessage 渲染所需字段） */
export interface RoomMessagePayload {
  messageId: string
  conversationId: string
  role: "user" | "assistant"
  content: string
  senderUserId: string | null
  senderAgentId: string | null
  senderName: string | null
  /** 外部渠道客户消息的来源渠道（feishu/whatsapp/...）；web = 项目群内真人 */
  channel: string | null
  createdAt: string
}

/** room.task.created / room.task.updated 的任务投影（P2-9 三环节事件回流） */
export interface RoomTaskPayload {
  taskId: string
  title: string
  status: string
  previousStatus?: string | null
  byName?: string | null
}

export interface ProjectRoomEvent {
  eventId: string
  eventType: ProjectRoomEventType
  projectId: string
  conversationId: string
  workspaceId: string
  payload:
    | RoomMessagePayload
    | RoomTaskPayload
    | { agentId: string; agentName: string; delta: string; done: boolean }
    | { mode: string; byUserId: string | null; reason: string | null }
  timestamp: string
  version: "1.0"
}

// ============================================================
// 订阅者注册表
// ============================================================

interface ProjectRoomSubscriber {
  controller: ReadableStreamDefaultController<Uint8Array>
  filter: { workspaceId?: string; projectId?: string; conversationId?: string }
  connectedAt: number
}

// 2026-10-30 修复（实时投递断裂，实测定位）：订阅者注册表必须为进程级单例。
// Turbopack dev 按路由分包时同一模块会产生多个实例——模块级 Map 导致「流路由订阅的
// 注册表」与「回合管线（im/project-chat-turn → broadcastRoomMessage）发射的注册表」
// 分裂，快照可达但实时帧全丢（动态流式失效，只能静态刷新）。
// globalThis 承载与 prisma 单例（lib/prisma.ts globalForPrisma）同款范式。
const globalForRoomEmitter = globalThis as unknown as {
  __orrixProjectRoomSubscribers?: Map<string, ProjectRoomSubscriber>
}
const subscribers =
  globalForRoomEmitter.__orrixProjectRoomSubscribers ??
  (globalForRoomEmitter.__orrixProjectRoomSubscribers = new Map<string, ProjectRoomSubscriber>())
const encoder = new TextEncoder()

// ============================================================
// 公开 API
// ============================================================

export function subscribeProjectRoomEvents(
  id: string,
  controller: ReadableStreamDefaultController<Uint8Array>,
  filter: { workspaceId?: string; projectId?: string; conversationId?: string } = {},
): void {
  subscribers.set(id, { controller, filter, connectedAt: Date.now() })
  logger.info("[project-room] 新订阅", { id, subscriberCount: subscribers.size })
}

export function unsubscribeProjectRoomEvents(id: string): void {
  subscribers.delete(id)
  logger.info("[project-room] 取消订阅", { id, subscriberCount: subscribers.size })
}

export function getProjectRoomSubscriberCount(): number {
  return subscribers.size
}

// ============================================================
// 事件发射
// ============================================================

function formatSSEFrame(event: ProjectRoomEvent): Uint8Array {
  return encoder.encode(`event: ${event.eventType}\ndata: ${JSON.stringify(event)}\n\n`)
}

function matchesFilter(event: ProjectRoomEvent, filter: ProjectRoomSubscriber["filter"]): boolean {
  if (filter.workspaceId && filter.workspaceId !== event.workspaceId) return false
  if (filter.projectId && filter.projectId !== event.projectId) return false
  if (filter.conversationId && filter.conversationId !== event.conversationId) return false
  return true
}

/**
 * 发射一个项目房间事件（fail-safe：单订阅者异常剔除，不影响其他订阅者；
 * 事件序列化异常仅记日志不抛出 —— 与 runtime-events-emitter 同款防护）。
 */
export function emitProjectRoomEvent(event: ProjectRoomEvent): void {
  let frame: Uint8Array
  try {
    frame = formatSSEFrame(event)
  } catch (err) {
    logger.error("[project-room] 事件序列化失败", { error: err instanceof Error ? err.message : String(err) })
    return
  }
  for (const [id, entry] of subscribers) {
    if (!matchesFilter(event, entry.filter)) continue
    try {
      entry.controller.enqueue(frame)
    } catch {
      subscribers.delete(id)
    }
  }
}
