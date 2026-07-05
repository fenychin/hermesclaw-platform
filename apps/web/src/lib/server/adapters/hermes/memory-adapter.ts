/**
 * Hermes Memory Adapter —— M5 阶段占位实现
 *
 * 当前真实 Hermes Agent（`hermes mcp serve`）不暴露 memory 读写 MCP 工具，
 * 因此本适配器显式返回 NOT_SUPPORTED 状态，供调用方降级处理。
 *
 * ## 状态
 *
 * - M5：占位适配器，返回 NOT_SUPPORTED
 * - M5b（计划中）：Hermes 以 MCP client 模式反向连接自建 memory MCP server
 * - M6+：真实 memory 读写能力
 *
 * ## 设计约束
 *
 * - 不抛出异常：调用方通过 status 字段区分"正常不支持"和"系统错误"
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
  /** 操作状态："not_supported" | "success" | "error" */
  status: "not_supported" | "success" | "error"
  /** 错误码（not_supported 或 error 时）。 */
  errorCode: "CAPABILITY_NOT_SUPPORTED" | "MEMORY_READ_ERROR"
  /** 可读原因说明。 */
  reason: string
  /** 能力键标识。 */
  capabilityKey: "hermes.memory"
  /** 查询结果（仅 success 时有值）。 */
  entries?: Array<{
    key: string
    value: unknown
    writtenAt: string
  }>
}

/** Memory 写入结果。 */
export interface MemoryWriteResult {
  /** 操作状态："not_supported" | "success" | "error" */
  status: "not_supported" | "success" | "error"
  /** 错误码（not_supported 或 error 时）。 */
  errorCode: "CAPABILITY_NOT_SUPPORTED" | "MEMORY_WRITE_ERROR"
  /** 可读原因说明。 */
  reason: string
  /** 能力键标识。 */
  capabilityKey: "hermes.memory"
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
// NOT_SUPPORTED 占位原因常量
// ============================================================

const NOT_SUPPORTED_REASON =
  `当前 hermes mcp serve 版本未暴露 memory 读写 MCP 工具，` +
  `此能力计划在 M5b 里程碑中通过反向 MCP client 集成补齐。`

// ============================================================
// queryMemory
// ============================================================

/**
 * 查询 Hermes 记忆。
 *
 * **M5 阶段**：返回 NOT_SUPPORTED 占位结果，不抛出异常。
 * 调用方应检查 result.status 字段并降级处理。
 *
 * M5b 阶段替换为真实 MCP client memory 查询实现。
 *
 * @param _sessionId - Hermes 会话 ID（当前未使用，M5b 阶段将用于通过会话租约调用）
 * @param _query - 查询参数（键名或模式）
 * @returns MemoryQueryResult
 */
export async function queryMemory(
  _sessionId: string,
  _query: { key?: string; pattern?: string },
): Promise<MemoryQueryResult> {
  return {
    status: "not_supported",
    errorCode: "CAPABILITY_NOT_SUPPORTED",
    reason: NOT_SUPPORTED_REASON,
    capabilityKey: "hermes.memory",
  }
}

// ============================================================
// writeMemory
// ============================================================

/**
 * 写入 Hermes 记忆。
 *
 * **M5 阶段**：返回 NOT_SUPPORTED 占位结果，不抛出异常。
 * 调用方应检查 result.status 字段并降级处理。
 *
 * M5b 阶段替换为真实 MCP client memory 写入实现。
 *
 * @param _sessionId - Hermes 会话 ID（当前未使用，M5b 阶段将用于通过会话租约调用）
 * @param _entry - 要写入的记忆条目
 * @returns MemoryWriteResult
 */
export async function writeMemory(
  _sessionId: string,
  _entry: MemoryEntry,
): Promise<MemoryWriteResult> {
  return {
    status: "not_supported",
    errorCode: "CAPABILITY_NOT_SUPPORTED",
    reason: NOT_SUPPORTED_REASON,
    capabilityKey: "hermes.memory",
  }
}
