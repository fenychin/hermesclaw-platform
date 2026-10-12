/**
 * Event Stream 模块 barrel — 事件发射器 + 执行总线 + Intel SSE 流 + Mock 发生器
 *
 * v3.44.11-dev：从 4 个顶层文件重组为 event-stream/ 子目录
 * （详见 upstream-decisions.md UIRR 决策记录）
 *
 * 子模块：
 * - event-emitter: 全局 SSE 广播 + ExecutionEvent 事件发射 + 旧枚举兼容层
 * - execution-bus: 任务执行事件总线（dispatchTask + subscribeExecutionEvents）
 * - intel-stream: 行业情报 SSE 流（emitIntelEvent + 断线重连补偿）
 * - intel-mock-generator: 仅开发/测试用的 Mock 事件发生器
 */

// Event Emitter — 事件发射器
export {
  emitEvent,
  subscribeEvents,
  unsubscribeEvents,
  getSubscriberCount,
  sendHeartbeat,
  registerEventPublisher,
  // 兼容层：旧枚举事件 → 标准 ExecutionEvent 转换
  emitOpenClawEvent,
  emitWorkflowEvent,
} from './event-emitter'
export type { EventPublisher, EventSubscriptionFilter } from './event-emitter'

// Execution Bus — 执行总线
export {
  subscribeExecutionEvents,
  emitBusEvent,
  dispatchTask,
} from './execution-bus'
export type { ExecutorCallback } from './execution-bus'

// Intel SSE Stream — 行业情报事件流
export {
  subscribeIntelStream,
  unsubscribeIntelStream,
  getIntelSubscriberCount,
  emitIntelEvent,
  sendIntelHeartbeat,
  sendFlowTickCompensation,
  getRecentFlowTicks,
} from './intel-stream'
export type { IntelStreamFilter } from './intel-stream'

// Intel SSE Mock Generator — Mock 事件发生器（仅开发/测试）
export {
  startIntelMockGenerator,
  stopIntelMockGenerator,
  isIntelMockRunning,
} from './intel-mock-generator'
