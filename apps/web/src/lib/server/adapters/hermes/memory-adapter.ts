/**
 * Hermes Memory MCP Adapter —— M11.2 文档化
 *
 * 当前实现：queryMemory / writeMemory 返回 partial_capability + degradedTo 列表，
 *          与 capability-registry.isPartialCapability("hermes.memory") 对齐。
 *          调用方应降级到 hermes.kernel.memory（Prisma MemoryService）。
 *
 * ## 状态
 *
 * - M11.2（当前）：partial_capability，调用方降级到 MemoryService
 * - M12 议题：
 *   1. Supermemory SDK 集成（无任何代码证据，0% 实现）
 *   2. Hermes Memory MCP 工具暴露（上游 Hermes Agent 不暴露 memory 读写）
 *   3. MemoryAccessLog 真实写入路径（仅 recordAccess 函数定义，无 caller）
 *
 * ## 设计约束
 *
 * - 不抛出异常：调用方通过 status 字段区分"部分支持"和"系统错误"
 * - 不依赖 Prisma / Next.js（纯逻辑层）
 * - 复用与 session-adapter 相同的租约模型（共享同一次 sticky 租约）
 *
 * @module hermes-adapter
 */

// ============================================================
// 类型定义
// ============================================================

/** Memory 查询结果。 */
export interface MemoryQueryResult {
  /** 操作状态："partial_capability" | "success" | "error" */
  status: "partial_capability" | "success" | "error"
  /** 错误码（partial_capability 或 error 时）。 */
  errorCode: "CAPABILITY_PARTIAL" | "MEMORY_READ_ERROR"
  /** 可读原因说明。 */
  reason: string
  /** 能力键标识。 */
  capabilityKey: "hermes.memory"
  /** 部分能力可降级到的 capabilityKey 列表（与 capability-registry.isPartialCapability 对齐）。 */
  degradedTo?: string[]
  /** 查询结果（仅 success 时有值）。 */
  entries?: Array<{
    key: string
    value: unknown
    writtenAt: string
  }>
}

/** Memory 写入结果。 */
export interface MemoryWriteResult {
  /** 操作状态："partial_capability" | "success" | "error" */
  status: "partial_capability" | "success" | "error"
  /** 错误码（partial_capability 或 error 时）。 */
  errorCode: "CAPABILITY_PARTIAL" | "MEMORY_WRITE_ERROR"
  /** 可读原因说明。 */
  reason: string
  /** 能力键标识。 */
  capabilityKey: "hermes.memory"
  /** 部分能力可降级到的 capabilityKey 列表（与 capability-registry.isPartialCapability 对齐）。 */
  degradedTo?: string[]
  /** 写入确认（仅 success 时有值）。 */
  writtenKey?: string
}

/** Memory 写入条目。 */
export interface MemoryEntry {
  key: string
  value: unknown
  /** 记忆层级：short / mid / long */
  level?: "short" | "mid" | "long"
  /** TTL（秒），仅 short/mid 有效 */
  ttl?: number
}

// ============================================================
// PARTIAL 占位原因常量
// ============================================================

const PARTIAL_REASON =
  `当前 hermes mcp serve 版本未暴露 memory 读写 MCP 工具，` +
  `本适配器已与 capability-registry.isPartialCapability 对齐为 partial_capability，` +
  `调用方应降级至 hermes.kernel.memory（Prisma MemoryService 兜底）。` +
  `真实 MCP client memory 集成计划在 M12 里程碑。`

/** 部分能力可降级到的 capabilityKey（与 capability-registry.PARTIAL_CAPABILITIES 对齐）。 */
const DEGRADED_TO = ["hermes.kernel.memory"]

// ============================================================
// queryMemory
// ============================================================

/**
 * 查询 Hermes 记忆。
 *
 * **M11.2 阶段**：返回 partial_capability 占位结果，提示调用方降级到
 * hermes.kernel.memory（Prisma MemoryService）。不抛出异常，调用方按 status 字段降级。
 *
 * M12 阶段替换为真实 MCP client memory 查询实现。
 *
 * @param _sessionId - Hermes 会话 ID（当前未使用，M12 阶段将用于通过会话租约调用）
 * @param _query - 查询参数（键名或模式）
 * @returns MemoryQueryResult
 */
export async function queryMemory(
  _sessionId: string,
  _query: { key?: string; pattern?: string },
): Promise<MemoryQueryResult> {
  return {
    status: "partial_capability",
    errorCode: "CAPABILITY_PARTIAL",
    reason: PARTIAL_REASON,
    capabilityKey: "hermes.memory",
    degradedTo: DEGRADED_TO,
  }
}

// ============================================================
// writeMemory
// ============================================================

/**
 * 写入 Hermes 记忆。
 *
 * **M11.2 阶段**：返回 partial_capability 占位结果，提示调用方降级到
 * hermes.kernel.memory（Prisma MemoryService）。不抛出异常，调用方按 status 字段降级。
 *
 * M12 阶段替换为真实 MCP client memory 写入实现。
 *
 * @param _sessionId - Hermes 会话 ID（当前未使用，M12 阶段将用于通过会话租约调用）
 * @param _entry - 要写入的记忆条目
 * @returns MemoryWriteResult
 */
export async function writeMemory(
  _sessionId: string,
  _entry: MemoryEntry,
): Promise<MemoryWriteResult> {
  return {
    status: "partial_capability",
    errorCode: "CAPABILITY_PARTIAL",
    reason: PARTIAL_REASON,
    capabilityKey: "hermes.memory",
    degradedTo: DEGRADED_TO,
  }
}
