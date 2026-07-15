/**
 * 流式连接公共常量（P2-3 修复）
 *
 * —— 统一 SSE/WS 重连 + 轮询降级相关常量，消除 4 个 Hook/Context 中的重复定义。
 *    原先 useExecutionEvents.ts / useChat.ts / intel-event-bus.ts / use-execution-proposal-stream.ts
 *    各自定义副本且 MAX_RECONNECT_ATTEMPTS 值不一致（6 vs 5），构成行为不一致隐患。
 *
 * 使用：
 *   import { MAX_RECONNECT_ATTEMPTS, RECONNECT_BASE_MS, ... } from "@/lib/streaming-constants"
 */

/** SSE/WS 断开后最大重连次数（指数退避：1s, 2s, 4s, 8s, 16s, 30s） */
export const MAX_RECONNECT_ATTEMPTS = 6

/** 重连退避基准延迟（毫秒） */
export const RECONNECT_BASE_MS = 1_000

/** 重连退避最大延迟（毫秒） */
export const RECONNECT_MAX_MS = 30_000

/** 轮询降级模式下的轮询间隔（毫秒） */
export const POLLING_INTERVAL_MS = 5_000

/** 工作流运行终态（用于轮询降级时判断是否停止） */
export const TERMINAL_STATUSES: string[] = ["completed", "failed", "cancelled"]
