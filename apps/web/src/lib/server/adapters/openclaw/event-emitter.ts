/**
 * ⚠️ DEPRECATED — 兼容层，已迁移至 @hermesclaw/openclaw-adapter
 *
 * 本文件不再持有任何实现，全部 re-export / 重命名自 @hermesclaw/openclaw-adapter。
 * 计划在 2026-08-01 删除。新代码请直接 import:
 *   import { emitEvent, subscribeEvents, ... } from '@hermesclaw/openclaw-adapter'
 *
 * 迁移记录：
 *   - 2026-07-07：subscribeExecutionEvents / emitBusEvent 迁移至 packages
 *   - 2026-07-13：emitOpenClawEvent / emitWorkflowEvent 迁移至 packages（v3.44.08-dev）
 *   - 现在：本文件 100% re-export shim，无任何本地实现
 */

import {
  emitEvent,
  subscribeEvents,
  unsubscribeEvents,
  getSubscriberCount,
  sendHeartbeat,
  registerEventPublisher,
  emitOpenClawEvent,
  emitWorkflowEvent,
} from '@hermesclaw/openclaw-adapter'

// ── 直接 re-export（同名）──
export { sendHeartbeat, registerEventPublisher }
export type { EventSubscriptionFilter, EventPublisher as ExecutionEventPublisher } from '@hermesclaw/openclaw-adapter'

// ── 旧 API 重命名 re-export ──
/** @deprecated 使用 @hermesclaw/openclaw-adapter 的 emitEvent */
export const emitExecutionEvent = emitEvent

/** @deprecated 使用 @hermesclaw/openclaw-adapter 的 subscribeEvents */
export const subscribeOpenClawEvents = subscribeEvents

/** @deprecated 使用 @hermesclaw/openclaw-adapter 的 unsubscribeEvents */
export const unsubscribeOpenClawEvents = unsubscribeEvents

/** @deprecated 使用 @hermesclaw/openclaw-adapter 的 getSubscriberCount */
export const getOpenClawSubscriberCount = getSubscriberCount

// ── 兼容层转换函数（v3.44.08-dev 从本文件迁移至 packages）──
// 现在直接 re-export 自 @hermesclaw/openclaw-adapter
export { emitOpenClawEvent, emitWorkflowEvent }
