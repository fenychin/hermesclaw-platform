/**
 * ⚠️ DEPRECATED — 兼容层，仅保留 re-export
 *
 * 原 OpenClaw Adapter 已完整迁移至 @hermesclaw/openclaw-adapter。
 * 本文件将在 **2026-07-01** 前删除。
 *
 * 迁移路径：
 *   import { createOpenClawAdapter } from '@hermesclaw/openclaw-adapter'
 *   const adapter = createOpenClawAdapter(config)
 *   const { eventId } = await adapter.dispatch(envelope)
 *   const unsubscribe = adapter.subscribe(taskId, (event) => { ... })
 */

// ── 重新导出至 @hermesclaw/openclaw-adapter ──
export {
  createOpenClawAdapter,
} from '@hermesclaw/openclaw-adapter'
export type { ExecutionAdapter } from '@hermesclaw/openclaw-adapter'

// ── openclawClient（Hermes Kernel 编排层，v3.44.08-dev 修正标注）──
// 含 skill vs http 路由决策，属编排职责，不迁移到 packages。
// 详见 MIGRATION.md §3.2。
export { openclawClient } from './client'

// ── 事件发射器兼容导出 ──
export {
  emitExecutionEvent,
  emitOpenClawEvent,
  subscribeOpenClawEvents,
  unsubscribeOpenClawEvents,
  getOpenClawSubscriberCount,
  sendHeartbeat,
} from './event-emitter'
export type {
  EventSubscriptionFilter,
} from './event-emitter'

// ── 旧类型兼容导出 ──
export type {
  OpenClawExecuteTaskRequest,
  OpenClawTaskResult,
  OpenClawTaskStatus,
  OpenClawConnectorStatus,
  OpenClawConnectorHealth,
  OpenClawSyncDataRequest,
  OpenClawSyncResult,
  OpenClawSyncStatus,
} from './types'
