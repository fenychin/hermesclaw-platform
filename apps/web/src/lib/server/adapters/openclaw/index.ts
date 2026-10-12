/**
 * ⚠️ DEPRECATED — 兼容层，仅保留 re-export
 *
 * 原 OpenClaw Adapter 已完整迁移至 @hermesclaw/openclaw-adapter。
 * 本文件将在 **2026-08-01** 前删除（详见 MIGRATION.md §5）。
 *
 * 迁移路径：
 *   import { createOpenClawAdapter } from '@orrix/agent-os/adapter'
 *   import { emitEvent, subscribeEvents } from '@orrix/agent-os/adapter'
 *   const adapter = createOpenClawAdapter(config)
 *   const { eventId } = await adapter.dispatch(envelope)
 *   const unsubscribe = adapter.subscribe(taskId, (event) => { ... })
 */

// ── 重新导出至 @orrix/agent-os/adapter ──
export {
  createOpenClawAdapter,
} from '@orrix/agent-os/adapter'
export type { ExecutionAdapter } from '@orrix/agent-os/adapter'

// ── openclawClient（Hermes Kernel 编排层，v3.44.08-dev 修正标注）──
// 含 skill vs http 路由决策，属编排职责，不迁移到 packages。
// 详见 MIGRATION.md §3.2。
export { openclawClient } from './client'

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
